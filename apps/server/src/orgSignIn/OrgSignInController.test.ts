// @effect-diagnostics nodeBuiltinImport:off - drives the sign-in against a temporary home directory.
// @effect-diagnostics globalFetch:off - plays the browser that comes back to the loopback listener.
import * as NodeCrypto from "node:crypto";
import { parse as parseJsonc } from "jsonc-parser";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { type OrgSignInStatus, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";

import {
  FAKE_CONNECT_TOKEN,
  type FakeConnectServer,
  startFakeConnectServer,
} from "./fakeConnectServer.testkit.ts";
import {
  BUILT_IN_ORG_POLICY,
  BUILT_IN_ORG_SIGN_IN,
  OrgSignInController,
  type OrgSignInControllerDeps,
  type OrgProviderPolicy,
  orgDefaultModelPatch,
  orgPolicyFromBootstrap,
  resolveOrgSignInServer,
  storedOrgPolicy,
} from "./OrgSignInController.ts";
import { orgCredentialOverlay } from "./OrgSignInEnvironment.ts";
import {
  decodeBootstrap,
  decodeDefaultEfforts,
  decodeFeaturedModels,
  ensureGatewayProvider,
  ensureModelPickerReasoning,
  keychainKeyRef,
  type OrgSignInHost,
  resolveDefaultModel,
} from "./orgSignInMachine.ts";

interface Harness {
  readonly controller: OrgSignInController;
  readonly deps: OrgSignInControllerDeps;
  readonly home: string;
  readonly agentDir: string;
  readonly saved: { value: string | null };
  readonly commands: Array<{ command: string; args: ReadonlyArray<string>; input?: string }>;
  readonly keychain: Map<string, string>;
  readonly secrets: Map<string, string>;
  readonly mcp: Array<{ name: string; url: string }>;
  /** Each default model sign-in set: instance, model and the one it replaced. */
  readonly defaults: Array<[string, string, string | null]>;
  readonly phiPaths: string[];
  /** Every policy sign-in reported, in order. */
  readonly policies: Array<OrgProviderPolicy | null>;
  readonly logs: string[];
}

let fake: FakeConnectServer;
let homes: string[] = [];

beforeEach(async () => {
  fake = await startFakeConnectServer();
});

afterEach(async () => {
  await fake.close();
  await Promise.all(homes.map((home) => NodeFSP.rm(home, { recursive: true, force: true })));
  homes = [];
});

async function makeHarness(
  options: {
    readonly connectUrl?: string | null;
    readonly platform?: NodeJS.Platform;
    readonly phiOnPath?: boolean;
    readonly stored?: string | null;
  } = {},
): Promise<Harness> {
  const home = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "p3-org-sign-in-"));
  homes.push(home);
  const agentDir = NodePath.join(home, ".pi", "agent");
  const saved = { value: options.stored ?? null };
  const commands: Harness["commands"] = [];
  const keychain = new Map<string, string>();
  const secrets = new Map<string, string>();
  const mcp: Harness["mcp"] = [];
  const defaults: Harness["defaults"] = [];
  const phiPaths: string[] = [];
  const policies: Harness["policies"] = [];
  const logs: string[] = [];
  let phiInstalled = options.phiOnPath ?? true;
  const installedPhi = NodePath.join(home, ".local", "bin", "phi");

  const run: OrgSignInHost["run"] = async (command, args, runOptions = {}) => {
    commands.push({
      command,
      args,
      ...(runOptions.input === undefined ? {} : { input: runOptions.input }),
    });
    if (command === "security") {
      if (args[0] === "-i") {
        const match = /-a "([^"]+)" -w "([^"]+)"/.exec(runOptions.input ?? "");
        if (match) keychain.set(match[1]!, match[2]!);
        return { code: 0, stdout: "", stderr: "" };
      }
      const account = args[args.indexOf("-a") + 1]!;
      if (args[0] === "find-generic-password") {
        const key = keychain.get(account);
        return key === undefined
          ? { code: 44, stdout: "", stderr: "not found" }
          : { code: 0, stdout: `${key}\n`, stderr: "" };
      }
      if (args[0] === "delete-generic-password") keychain.delete(account);
      return { code: 0, stdout: "", stderr: "" };
    }
    if (command === "sh") {
      phiInstalled = true;
      return { code: 0, stdout: "", stderr: "" };
    }
    const isPhi =
      command === "phi"
        ? phiInstalled && (options.phiOnPath ?? true)
        : command === installedPhi && phiInstalled;
    if (!isPhi) throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: "ENOENT" });
    if (args[0] === "--version") return { code: 0, stdout: "1.4.0", stderr: "" };
    const install = /^\/hub install (\S+)$/.exec(args[2] ?? "");
    if (install) {
      const statePath = NodePath.join(agentDir, "hub", "state.json");
      await NodeFSP.mkdir(NodePath.dirname(statePath), { recursive: true });
      // Phi's current shape: rows under `bundles`, next to client-wide fields.
      await NodeFSP.writeFile(
        statePath,
        JSON.stringify({
          bundles: { [install[1]!]: { version: 1, track: "latest", enabled: true } },
          lastUpdateCheck: "2026-11-09T00:00:00.000Z",
        }),
      );
    }
    return { code: 0, stdout: "", stderr: "" };
  };

  const deps: OrgSignInControllerDeps = {
    organization: "Acme",
    connectUrl: options.connectUrl === undefined ? fake.url : options.connectUrl,
    deviceName: "P3 Code on test",
    load: async () => saved.value,
    save: async (value) => {
      saved.value = value;
    },
    host: async () => ({
      platform: options.platform ?? "linux",
      home,
      phiAgentDir: agentDir,
      secrets: {
        get: async (name) => secrets.get(name) ?? null,
        set: async (name, value) => {
          if (value === null) secrets.delete(name);
          else secrets.set(name, value);
        },
      },
      run,
    }),
    configuredPhiBinary: async () => undefined,
    phiInstallScript: "echo install-phi",
    setPhiBinaryPath: async (path) => {
      phiPaths.push(path);
    },
    upsertMcpServer: async (server) => {
      mcp.push(server);
    },
    setDefaultModel: async (instanceId, model, previousModel) => {
      defaults.push([instanceId, model, previousModel]);
    },
    randomId: () => "device-1",
    log: (message) => {
      logs.push(message);
    },
    setPolicy: async (policy) => {
      policies.push(policy);
    },
    pollIntervalMs: () => 5,
  };
  return {
    controller: new OrgSignInController(deps),
    deps,
    home,
    agentDir,
    saved,
    commands,
    keychain,
    secrets,
    mcp,
    defaults,
    phiPaths,
    policies,
    logs,
  };
}

function waitFor(
  controller: OrgSignInController,
  predicate: (status: OrgSignInStatus) => boolean,
): Promise<OrgSignInStatus> {
  return new Promise((resolve) => {
    if (predicate(controller.status())) return resolve(controller.status());
    const unsubscribe = controller.subscribe((status) => {
      if (!predicate(status)) return;
      unsubscribe();
      resolve(status);
    });
  });
}

const settled = (status: OrgSignInStatus) =>
  status.phase !== "waiting" && status.phase !== "setting-up" && status.progress === null;

const readJson = async (path: string) =>
  JSON.parse(await NodeFSP.readFile(path, "utf8")) as Record<string, unknown>;

async function signIn(harness: Harness): Promise<OrgSignInStatus> {
  await harness.controller.init();
  const waiting = await harness.controller.start();
  expect(waiting.phase).toBe("waiting");
  expect(waiting.userCode).toBe("ABCD-EFGH");
  expect(waiting.verifyUrl).toBe(`${fake.url}/connect?code=ABCD-EFGH`);
  return waitFor(harness.controller, settled);
}

const ada = { PHI_USER_EMAIL: "ada@example.com" };

describe("OrgSignInController", () => {
  it("is inert without a connect URL", async () => {
    let loaded = false;
    const harness = await makeHarness({ connectUrl: null });
    const controller = new OrgSignInController({
      ...harness.deps,
      load: async () => {
        loaded = true;
        return null;
      },
    });
    await controller.init();
    expect(controller.status().phase).toBe("unavailable");
    expect(loaded).toBe(false);
    await expect(controller.start()).rejects.toThrow("no organization");
    expect(fake.requests).toHaveLength(0);
    expect(harness.commands).toHaveLength(0);
  });

  it("offers the build's server unless a policy names its own or turns sign-in off", () => {
    const builtIn = { organization: "Exowatt", connectUrl: "https://p3cloud.example" };
    expect(BUILT_IN_ORG_SIGN_IN?.connectUrl).toBe("https://p3cloud.apps.exowatt.com");
    expect(resolveOrgSignInServer(undefined, builtIn)).toEqual(builtIn);
    expect(resolveOrgSignInServer("Plain Corp", builtIn)).toEqual(builtIn);
    expect(resolveOrgSignInServer({ name: "Acme" }, builtIn)).toEqual(builtIn);
    expect(
      resolveOrgSignInServer({ name: "Acme", connectUrl: "https://connect.acme" }, builtIn),
    ).toEqual({ organization: "Acme", connectUrl: "https://connect.acme" });
    expect(resolveOrgSignInServer({ name: "Acme", connectUrl: "" }, builtIn)).toEqual({
      organization: "Acme",
      connectUrl: null,
    });
    expect(resolveOrgSignInServer(undefined, null)).toEqual({
      organization: null,
      connectUrl: null,
    });
  });

  it("signs in, stores the key for phi and applies bundles, MCP servers and the default model", async () => {
    const harness = await makeHarness();
    const status = await signIn(harness);

    expect(status).toMatchObject({
      phase: "ready",
      organization: "Acme",
      person: { email: "ada@example.com", displayName: "Ada Lovelace", avatarUrl: null },
      tier: "engineer",
      modelCount: 2,
      error: null,
      userCode: null,
    });
    // Phi had no `acme` provider: sign-in adds one that reaches the gateway.
    expect(await readJson(NodePath.join(harness.agentDir, "models.json"))).toEqual({
      providers: {
        acme: {
          name: "Acme Gateway",
          baseUrl: "http://127.0.0.1:9/gateway",
          api: "openai-completions",
          authHeader: true,
          models: [{ id: "opus" }, { id: "sonnet" }],
        },
      },
    });
    expect(await readJson(NodePath.join(harness.agentDir, "settings.json"))).toEqual({
      defaultProvider: "acme",
      defaultModel: "opus",
    });
    const auth = await readJson(NodePath.join(harness.agentDir, "auth.json"));
    expect(auth.acme).toEqual({ type: "api_key", key: "sk-test-key-0001" });
    const mode = (await NodeFSP.stat(NodePath.join(harness.agentDir, "auth.json"))).mode & 0o777;
    expect(mode).toBe(0o600);
    expect(await readJson(NodePath.join(harness.agentDir, "hub.json"))).toEqual({
      url: fake.url,
      token: FAKE_CONNECT_TOKEN,
      handle: "ada",
      email: "ada@example.com",
    });
    expect(harness.commands.filter((entry) => entry.args[2]?.startsWith("/hub install"))).toEqual([
      { command: "phi", args: ["-p", "--no-session", "/hub install acme/gateway-models"] },
    ]);
    expect(harness.mcp).toEqual([{ name: "tickets", url: "https://tickets.example.com/mcp" }]);
    expect(harness.defaults).toEqual([["phi", "acme/opus", null]]);
    // The token is kept for the next launch; the key itself is not.
    expect(harness.saved.value).toContain(FAKE_CONNECT_TOKEN);
    expect(harness.saved.value).not.toContain("sk-test-key-0001");
    const bootstrap = fake.requests.find((request) => request.path === "/api/connect/bootstrap");
    expect(bootstrap?.body).toEqual({ device_id: "device-1", device_name: "P3 Code on test" });
  });

  it("re-uses the key this machine holds, and gets a new one when it lost it", async () => {
    const harness = await makeHarness();
    await signIn(harness);
    const authPath = NodePath.join(harness.agentDir, "auth.json");
    const bootstraps = () =>
      fake.requests.filter((request) => request.path === "/api/connect/bootstrap");

    const reused = await harness.controller.refresh();
    expect(reused).toMatchObject({ phase: "ready", error: null });
    // Already installed bundles are left to phi's own updater.
    expect(
      harness.commands.filter((entry) => entry.args[2]?.startsWith("/hub install")),
    ).toHaveLength(1);
    expect(bootstraps().at(-1)?.body.key_sha256).toBe(fake.issuedKeySha256);
    expect((await readJson(authPath)).acme).toEqual({ type: "api_key", key: "sk-test-key-0001" });

    await NodeFSP.writeFile(authPath, "{}");
    fake.nextKey = "sk-test-key-0002";
    const rotated = await harness.controller.refresh();
    expect(rotated).toMatchObject({ phase: "ready", error: null });
    expect(bootstraps().at(-1)?.body.key_sha256).toBeUndefined();
    expect((await readJson(authPath)).acme).toEqual({ type: "api_key", key: "sk-test-key-0002" });
  });

  it("keeps the key in the macOS keychain and points phi at it with a command ref", async () => {
    const harness = await makeHarness({ platform: "darwin" });
    await signIn(harness);

    expect(harness.keychain.get("acme")).toBe("sk-test-key-0001");
    const auth = await readJson(NodePath.join(harness.agentDir, "auth.json"));
    expect(auth.acme).toEqual({ type: "api_key", key: keychainKeyRef("acme") });
    expect(keychainKeyRef("acme")).toBe(
      "!security find-generic-password -s 'P3 Code organization sign-in' -a 'acme' -w",
    );
    // The key goes to `security` on stdin, never in its arguments.
    for (const entry of harness.commands) expect(entry.args.join(" ")).not.toContain("sk-test-key");

    // Someone removed phi's entry; the keychain still has the key, so P3 points phi at it again.
    await NodeFSP.writeFile(NodePath.join(harness.agentDir, "auth.json"), "{}");
    await harness.controller.refresh();
    const last = fake.requests
      .filter((request) => request.path === "/api/connect/bootstrap")
      .at(-1);
    expect(last?.body.key_sha256).toBe(fake.issuedKeySha256);
    expect(harness.controller.status().error).toBeNull();
    expect((await readJson(NodePath.join(harness.agentDir, "auth.json"))).acme).toEqual({
      type: "api_key",
      key: keychainKeyRef("acme"),
    });

    await harness.controller.signOut();
    expect(harness.keychain.has("acme")).toBe(false);
  });

  it("shows pending approval without a key", async () => {
    fake.tier = "staff";
    fake.avatarUrl = "https://lh3.googleusercontent.com/a/ada";
    const harness = await makeHarness();
    const status = await signIn(harness);

    expect(status).toMatchObject({
      phase: "pending-approval",
      person: { avatarUrl: "https://lh3.googleusercontent.com/a/ada" },
      tier: "staff",
      message: "Your access is waiting for approval.",
      error: null,
    });
    await expect(
      NodeFSP.readFile(NodePath.join(harness.agentDir, "auth.json"), "utf8"),
    ).rejects.toThrow();
    expect(harness.mcp).toHaveLength(1);
    expect(harness.defaults).toHaveLength(0);
  });

  it("signs out locally on 401 and removes only what it wrote", async () => {
    const harness = await makeHarness();
    await signIn(harness);
    fake.bootstrapStatus = 401;

    const status = await harness.controller.refresh();

    expect(status.phase).toBe("signed-out");
    expect(status.error).toBe("Your sign-in ended. Sign in again.");
    expect(status.person).toBeNull();
    expect((await readJson(NodePath.join(harness.agentDir, "auth.json"))).acme).toBeUndefined();
    await expect(NodeFSP.access(NodePath.join(harness.agentDir, "hub.json"))).rejects.toThrow();
    expect(harness.saved.value).not.toContain(FAKE_CONNECT_TOKEN);
    expect(harness.saved.value).toContain("device-1");
  });

  it("sign out revokes on the server and keeps the person's own hub login and key", async () => {
    const harness = await makeHarness();
    await NodeFSP.mkdir(harness.agentDir, { recursive: true });
    const ownHub = { url: "https://hub.example.com", token: `phk_${"b".repeat(40)}` };
    await NodeFSP.writeFile(NodePath.join(harness.agentDir, "hub.json"), JSON.stringify(ownHub));
    const ownAuth = {
      acme: { type: "api_key", key: "sk-their-own" },
      other: { type: "api_key", key: "x" },
    };
    await NodeFSP.writeFile(NodePath.join(harness.agentDir, "auth.json"), JSON.stringify(ownAuth));
    await signIn(harness);

    const status = await harness.controller.signOut();

    expect(status.phase).toBe("signed-out");
    expect(status.error).toBeNull();
    const signout = fake.requests.find((request) => request.path === "/api/connect/signout");
    expect(signout).toMatchObject({
      authorization: `Bearer ${FAKE_CONNECT_TOKEN}`,
      body: { device_id: "device-1" },
    });
    expect(await readJson(NodePath.join(harness.agentDir, "hub.json"))).toEqual(ownHub);
    expect(await readJson(NodePath.join(harness.agentDir, "auth.json"))).toEqual(ownAuth);
    expect(harness.secrets.size).toBe(0);
  });

  it("keeps a key the person set up for the gateway provider and still applies the rest", async () => {
    const harness = await makeHarness();
    await NodeFSP.mkdir(harness.agentDir, { recursive: true });
    const authPath = NodePath.join(harness.agentDir, "auth.json");
    const own = { type: "api_key", key: "sk-their-own" };
    await NodeFSP.writeFile(authPath, JSON.stringify({ acme: own }));
    const bootstraps = () =>
      fake.requests.filter((request) => request.path === "/api/connect/bootstrap");

    const status = await signIn(harness);

    expect(status).toMatchObject({ phase: "ready", error: null });
    expect((await readJson(authPath)).acme).toEqual(own);
    expect(
      (await NodeFSP.readdir(harness.agentDir)).some((name) => name.startsWith("auth.json.bak-")),
    ).toBe(false);
    expect(harness.logs).toContain("Org sign-in: kept the existing key in phi's auth.json");
    // Models and defaults still arrive.
    expect(await readJson(NodePath.join(harness.agentDir, "settings.json"))).toEqual({
      defaultProvider: "acme",
      defaultModel: "opus",
    });
    expect(harness.defaults).toEqual([["phi", "acme/opus", null]]);

    // P3's own key waits in its secrets, so the next sync re-uses it instead of asking again.
    const issued = fake.issuedKeySha256;
    await harness.controller.refresh();
    expect(bootstraps().at(-1)?.body.key_sha256).toBe(issued);
    expect(fake.issuedKeySha256).toBe(issued);
    expect((await readJson(authPath)).acme).toEqual(own);
  });

  it("replaces the key it wrote itself when the server sends a new one", async () => {
    const harness = await makeHarness();
    await signIn(harness);
    const authPath = NodePath.join(harness.agentDir, "auth.json");
    expect((await readJson(authPath)).acme).toEqual({ type: "api_key", key: "sk-test-key-0001" });

    // The server rotates the key.
    fake.issuedKeySha256 = null;
    fake.nextKey = "sk-test-key-0002";
    await harness.controller.refresh();

    expect((await readJson(authPath)).acme).toEqual({ type: "api_key", key: "sk-test-key-0002" });
    expect(harness.logs).not.toContain("Org sign-in: kept the existing key in phi's auth.json");
  });

  it("installs Phi when it is missing and points P3 at it", async () => {
    const harness = await makeHarness({ phiOnPath: false });
    const status = await signIn(harness);

    expect(status.phase).toBe("ready");
    expect(harness.commands.some((entry) => entry.command === "sh")).toBe(true);
    const installed = NodePath.join(harness.home, ".local", "bin", "phi");
    expect(harness.phiPaths).toEqual([installed]);
    expect(
      harness.commands.some((entry) => entry.command === installed && entry.args[0] === "-p"),
    ).toBe(true);
  });

  it("reports a denied sign-in", async () => {
    fake.pollStatus = "denied";
    const harness = await makeHarness();
    const status = await signIn(harness);
    expect(status).toMatchObject({ phase: "signed-out", error: "The sign-in was denied." });
  });

  it("keeps the sign-in when the server is down and says so", async () => {
    const harness = await makeHarness();
    await signIn(harness);
    fake.bootstrapStatus = 503;
    const status = await harness.controller.refresh();
    expect(status.phase).toBe("ready");
    expect(status.error).toContain("key service down");
    expect((await readJson(NodePath.join(harness.agentDir, "auth.json"))).acme).toBeDefined();
  });

  it("updates phi's own gateway provider without removing models or overriding defaults", async () => {
    const harness = await makeHarness();
    await NodeFSP.mkdir(harness.agentDir, { recursive: true });
    const modelsPath = NodePath.join(harness.agentDir, "models.json");
    const own = { id: "opus", name: "Opus (mine)", contextWindow: 1_000_000 };
    await NodeFSP.writeFile(
      modelsPath,
      JSON.stringify({
        providers: {
          acme: {
            name: "Mine",
            baseUrl: "https://old.example",
            api: "openai-completions",
            models: [own, { id: "retired" }],
          },
          other: { baseUrl: "https://other.example", models: [{ id: "x" }] },
        },
      }),
    );
    // The organization's hub model bundle, already installed, defines `haiku` with its metadata.
    const bundleDir = NodePath.join(harness.agentDir, "hub", "bundles", "acme", "models", "v1");
    await NodeFSP.mkdir(NodePath.join(bundleDir, "models"), { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(bundleDir, "models", "models.json"),
      JSON.stringify({
        providers: { acme: { models: [{ id: "haiku", contextWindow: 200_000 }] } },
      }),
    );
    await NodeFSP.writeFile(
      NodePath.join(harness.agentDir, "hub", "state.json"),
      JSON.stringify({
        bundles: { "acme/gateway-models": { enabled: true, kinds: ["models"], path: bundleDir } },
      }),
    );
    await NodeFSP.writeFile(
      NodePath.join(harness.agentDir, "settings.json"),
      JSON.stringify({ defaultModel: "x", theme: "dark" }),
    );
    fake.gatewayModels = ["opus", "sonnet", "haiku"];

    await signIn(harness);
    fake.gatewayModels = ["opus", "sonnet", "haiku", "kimi"];
    await harness.controller.refresh();

    expect((await readJson(modelsPath)).providers).toEqual({
      acme: {
        name: "Mine",
        baseUrl: "http://127.0.0.1:9/gateway",
        api: "openai-completions",
        models: [own, { id: "retired" }, { id: "sonnet" }, { id: "kimi" }],
      },
      other: { baseUrl: "https://other.example", models: [{ id: "x" }] },
    });
    const backups = (await NodeFSP.readdir(harness.agentDir)).filter((name) =>
      name.startsWith("models.json.bak-p3-sign-in-"),
    );
    expect(backups).toHaveLength(1);
    expect(await readJson(NodePath.join(harness.agentDir, "settings.json"))).toEqual({
      defaultModel: "x",
      theme: "dark",
    });
  });

  it("reads and edits phi's commented models.json and settings.json, keeping the comments", async () => {
    const harness = await makeHarness();
    await NodeFSP.mkdir(harness.agentDir, { recursive: true });
    const modelsPath = NodePath.join(harness.agentDir, "models.json");
    const settingsPath = NodePath.join(harness.agentDir, "settings.json");
    // Phi reads both as JSONC: comments and trailing commas are valid.
    await NodeFSP.writeFile(
      modelsPath,
      [
        "// Thin local-only overlay over the org catalog.",
        "{",
        '  "providers": {',
        '    "local": { "baseUrl": "http://127.0.0.1:8080", "models": [{ "id": "dsv4" }] }, // test box',
        "  },",
        "}",
        "",
      ].join("\n"),
    );
    await NodeFSP.writeFile(settingsPath, '{\n  // mine\n  "theme": "dark",\n}\n');

    const status = await signIn(harness);
    expect(status.error).toBeNull();

    const models = await NodeFSP.readFile(modelsPath, "utf8");
    expect(models).toContain("// Thin local-only overlay over the org catalog.");
    expect(models).toContain("// test box");
    expect(parseJsonc(models)).toEqual({
      providers: {
        local: { baseUrl: "http://127.0.0.1:8080", models: [{ id: "dsv4" }] },
        acme: {
          name: "Acme Gateway",
          baseUrl: "http://127.0.0.1:9/gateway",
          api: "openai-completions",
          authHeader: true,
          models: [{ id: "opus" }, { id: "sonnet" }],
        },
      },
    });
    const settings = await NodeFSP.readFile(settingsPath, "utf8");
    expect(settings).toContain("// mine");
    expect(parseJsonc(settings)).toEqual({
      theme: "dark",
      defaultProvider: "acme",
      defaultModel: "opus",
    });
  });

  it("keeps comments inside the provider it updates in phi's models.json", async () => {
    const harness = await makeHarness();
    const host = await harness.deps.host();
    await NodeFSP.mkdir(harness.agentDir, { recursive: true });
    const modelsPath = NodePath.join(harness.agentDir, "models.json");
    await NodeFSP.writeFile(
      modelsPath,
      [
        "{",
        '  "providers": {',
        '    "acme": {',
        "      // the gateway, moved in October",
        '      "baseUrl": "https://old.example",',
        '      "models": [',
        "        // my long-context opus",
        '        { "id": "opus", "contextWindow": 1000000 },',
        '        { "id": "kimi" }, // no effort',
        "      ],",
        "    },",
        "  },",
        "}",
        "",
      ].join("\n"),
    );

    await ensureGatewayProvider(host, {
      provider: "acme",
      name: "Acme Gateway",
      baseUrl: "https://gw.example",
      models: ["opus", "kimi", "sonnet"],
    });
    const tiers = { low: "low", high: "high" };
    expect(
      await ensureModelPickerReasoning(host, {
        efforts: ["low", "high"],
        models: [
          { slug: "acme/opus", label: "Opus", vendor: "anthropic", efforts: tiers },
          { slug: "acme/haiku", label: "Haiku", vendor: "anthropic", efforts: tiers },
        ],
      }),
    ).toBe(true);

    const text = await NodeFSP.readFile(modelsPath, "utf8");
    for (const comment of [
      "// the gateway, moved in October",
      "// my long-context opus",
      "// no effort",
    ]) {
      expect(text).toContain(comment);
    }
    expect(parseJsonc(text)).toEqual({
      providers: {
        acme: {
          baseUrl: "https://gw.example",
          models: [
            {
              id: "opus",
              contextWindow: 1_000_000,
              reasoning: true,
              thinkingLevelMap: { low: "low", high: "high" },
            },
            { id: "kimi" },
            { id: "sonnet" },
            { id: "haiku", reasoning: true, thinkingLevelMap: { low: "low", high: "high" } },
          ],
        },
      },
    });
    // Nothing left to change: no write.
    expect(
      await ensureModelPickerReasoning(host, {
        efforts: ["low", "high"],
        models: [{ slug: "acme/opus", label: "Opus", vendor: "anthropic", efforts: tiers }],
      }),
    ).toBe(false);
  });

  it("decodes a bootstrap from a P3 Cloud too old to send a policy", () => {
    const old = {
      status: "ready",
      person: { email: "ada@example.com" },
      gateway: { provider: "acme", base_url: "https://gw.example", models: ["opus"] },
      defaults: { provider: "acme", model: "opus" },
      refresh_after_seconds: 86_400,
    };
    const decoded = decodeBootstrap(old);
    expect(decoded.policy).toBeUndefined();
    expect(orgPolicyFromBootstrap(decoded.policy)).toBeNull();
    expect(orgPolicyFromBootstrap(decodeBootstrap({ ...old, policy: null }).policy)).toBeNull();

    // Keys this build does not know, inside the policy or beside it, are ignored.
    const withPolicy = decodeBootstrap({
      ...old,
      something_new: { a: 1 },
      policy: {
        schema_version: 1,
        providers: { allowed: ["claudeAgent", "notAProvider"], also: true },
        phi_models: { allowed: ["exowatt/sonnet", "exowatt/opus", " "] },
        default_model: "exowatt/opus",
        fingerprint: "sha256:abc",
        future: "field",
      },
    });
    expect(orgPolicyFromBootstrap(withPolicy.policy)).toEqual({
      providers: ["phi", "claudeAgent", "notAProvider"],
      phiModels: ["exowatt/sonnet", "exowatt/opus"],
      defaultModel: "exowatt/opus",
      fingerprint: "sha256:abc",
      modelPicker: null,
    });
    // Featured models keep only allowed ones, in the organization's order.
    expect(
      orgPolicyFromBootstrap(
        decodeBootstrap({
          ...old,
          policy: {
            phi_models: {
              allowed: ["exowatt/opus", "exowatt-1m/fable", "exowatt/gemini"],
              featured: ["exowatt/gemini", "acme/other", "exowatt-1m/fable", "exowatt/gemini"],
            },
          },
        }).policy,
      )?.phiFeatured,
    ).toEqual(["exowatt/gemini", "exowatt-1m/fable"]);
    const malformedFeatured = decodeBootstrap({
      ...old,
      policy: {
        phi_models: { allowed: ["exowatt/opus"], featured: ["exowatt/opus", null] },
      },
    });
    expect(orgPolicyFromBootstrap(malformedFeatured.policy)).not.toHaveProperty("phiFeatured");
    expect(decodeFeaturedModels(["exowatt/opus", " "])).toBeNull();
    expect(
      orgPolicyFromBootstrap(
        decodeBootstrap({ ...old, policy: { phi_models: { allowed: null, featured: null } } })
          .policy,
      ),
    ).not.toHaveProperty("phiFeatured");
    // Every field may be missing or null, and an empty model list restricts nothing.
    expect(
      orgPolicyFromBootstrap(
        decodeBootstrap({ ...old, policy: { providers: null, phi_models: { allowed: [] } } })
          .policy,
      ),
    ).toEqual({ ...BUILT_IN_ORG_POLICY });
  });

  it("ignores malformed featured metadata without failing sign-in and logs a warning", async () => {
    fake.policy = {
      phi_models: { allowed: ["acme/opus"], featured: ["acme/opus", null, " "] },
    };
    const harness = await makeHarness();
    const status = await signIn(harness);
    expect(status.phase).toBe("ready");
    expect(harness.policies.at(-1)).toMatchObject({ phiModels: ["acme/opus"] });
    expect(harness.policies.at(-1)).not.toHaveProperty("phiFeatured");
    expect(harness.logs).toContain("Org sign-in: ignored malformed featured Phi models");
  });

  it("applies the organization's policy, keeps it for offline restarts and drops it on sign-out", async () => {
    fake.policy = {
      schema_version: 1,
      providers: { allowed: ["phi", "claudeAgent"] },
      phi_models: { allowed: ["acme/opus", "acme/sonnet"] },
      default_model: "acme/sonnet",
      fingerprint: "sha256:1",
      model_picker: {
        view: "simple",
        efforts: ["low", "medium", "high", "max"],
        models: [
          { slug: "acme/opus", label: "Opus", vendor: "anthropic", efforts: { high: "high" } },
          // Not allowed: left out.
          { slug: "acme/haiku", label: "Haiku", vendor: "anthropic", efforts: null },
        ],
      },
      default_efforts: {
        "acme/opus": { level: "high", efforts: { low: "low", high: "high", max: "max" } },
        "acme/sonnet": { level: "medium", efforts: { medium: "medium", max: "xhigh" } },
        // Not allowed: left out.
        "acme/haiku": { level: "low", efforts: { low: "low" } },
      },
    };
    const efforts = ["low", "medium", "high", "max"];
    const modelPicker = {
      efforts,
      models: [
        { slug: "acme/opus", label: "Opus", vendor: "anthropic", efforts: { high: "high" } },
      ],
      // A P3 Cloud without tiers: every model under each effort.
      tiers: efforts.map((effort) => ({ effort, models: ["acme/opus"] })),
    };
    const expected: OrgProviderPolicy = {
      providers: ["phi", "claudeAgent"],
      phiModels: ["acme/opus", "acme/sonnet"],
      defaultModel: "acme/sonnet",
      fingerprint: "sha256:1",
      modelPicker,
      defaultEfforts: { "acme/opus": "high", "acme/sonnet": "medium" },
    };
    const harness = await makeHarness();
    await harness.controller.init();
    expect(harness.policies).toEqual([null]);
    await signIn(harness);
    expect(harness.policies.at(-1)).toEqual(expected);
    expect(storedOrgPolicy(harness.saved.value, fake.url)).toEqual(expected);
    // Only for the server it was signed in to.
    expect(storedOrgPolicy(harness.saved.value, "https://other.example")).toBeNull();
    // The picker's efforts and every level a default effort maps reach Phi.
    const models = await readJson(NodePath.join(harness.agentDir, "models.json"));
    expect((models.providers as Record<string, { models: unknown[] }>).acme?.models).toEqual([
      {
        id: "opus",
        reasoning: true,
        thinkingLevelMap: { low: "low", high: "high", max: "max" },
      },
      { id: "sonnet", reasoning: true, thinkingLevelMap: { medium: "medium", max: "xhigh" } },
    ]);
    // A sign-in kept before the simple picker and default efforts existed reads as having none.
    const old = JSON.parse(harness.saved.value!) as { policy: Record<string, unknown> };
    delete old.policy.modelPicker;
    delete old.policy.defaultEfforts;
    const { defaultEfforts: _defaultEfforts, ...withoutDefaults } = expected;
    expect(storedOrgPolicy(JSON.stringify(old), fake.url)).toEqual({
      ...withoutDefaults,
      modelPicker: null,
    });

    // Offline restart: the stored policy applies before (and without) a sync.
    harness.controller.dispose();
    fake.bootstrapStatus = 503;
    const restarted = await makeHarness({ stored: harness.saved.value });
    await restarted.controller.init();
    expect(restarted.policies).toEqual([expected]);
    expect((await restarted.controller.refresh()).error).toContain("key service down");
    expect(restarted.policies).toEqual([expected]);

    // The server changes it.
    fake.bootstrapStatus = 200;
    fake.policy = { providers: { allowed: ["phi"] } };
    await restarted.controller.refresh();
    expect(restarted.policies.at(-1)).toEqual({
      providers: ["phi"],
      phiModels: null,
      defaultModel: null,
      fingerprint: null,
      modelPicker: null,
    });

    await restarted.controller.signOut();
    expect(restarted.policies.at(-1)).toBeNull();
    expect(storedOrgPolicy(restarted.saved.value, fake.url)).toBeNull();
    restarted.controller.dispose();
  });

  it("drops the organization's policy when the server ends the sign-in", async () => {
    fake.policy = { providers: { allowed: ["claudeAgent"] } };
    const harness = await makeHarness();
    await signIn(harness);
    expect(harness.policies.at(-1)?.providers).toEqual(["phi", "claudeAgent"]);

    fake.bootstrapStatus = 401;
    await harness.controller.refresh();

    expect(harness.policies.at(-1)).toBeNull();
    expect(storedOrgPolicy(harness.saved.value, fake.url)).toBeNull();
  });

  it("falls back to the built-in policy with a P3 Cloud that sends none", async () => {
    const harness = await makeHarness();
    const status = await signIn(harness);
    expect(status.phase).toBe("ready");
    expect(harness.policies.every((policy) => policy === null)).toBe(true);
    expect(storedOrgPolicy(harness.saved.value, fake.url)).toBeNull();
    expect(BUILT_IN_ORG_POLICY).toEqual({
      providers: ["phi"],
      phiModels: null,
      defaultModel: null,
      fingerprint: null,
      modelPicker: null,
    });
  });

  it("reads the simple model picker, and a malformed one as the regular picker", () => {
    const policy = (model_picker: unknown, allowed?: ReadonlyArray<string>) =>
      orgPolicyFromBootstrap(
        decodeBootstrap({
          status: "ready",
          person: { email: "ada@example.com" },
          policy: {
            ...(allowed ? { phi_models: { allowed } } : {}),
            ...(model_picker === undefined ? {} : { model_picker }),
          },
        }).policy,
      )?.modelPicker;
    const tiers = { low: "low", medium: "medium", high: "high", max: "max" };
    // A P3 Cloud without tiers: every model under each effort.
    const everyTier = (models: ReadonlyArray<string>) =>
      ["low", "medium", "high", "max"].map((effort) => ({ effort, models }));
    expect(
      policy(
        {
          view: "simple",
          efforts: ["low", "medium", "high", "max", "turbo", "low"],
          models: [
            { slug: "acme/opus", label: "Opus", vendor: "anthropic", efforts: tiers },
            {
              slug: "acme/sol",
              label: "Sol",
              vendor: "openai",
              efforts: { ...tiers, max: "xhigh" },
            },
            { slug: "acme/kimi", label: " Kimi ", vendor: null, efforts: null },
            // Dropped: a repeat, no provider, a shell-unsafe slug, a missing slug.
            { slug: "acme/opus", label: "Again", vendor: "anthropic", efforts: tiers },
            { slug: "opus", label: "Bare" },
            { slug: "acme/$(rm -rf ~)", label: "Evil" },
            { label: "No slug" },
            "not a model",
            // Kept, with what this build cannot use left out.
            { slug: "acme/gemini-4", vendor: "google", efforts: { low: "low", max: "no way" } },
            { slug: "acme/glm", label: "GLM", efforts: { turbo: "fast" } },
          ],
          future: "field",
        },
        ["acme/opus", "acme/sol", "acme/kimi", "acme/gemini-4", "acme/glm"],
      ),
    ).toEqual({
      efforts: ["low", "medium", "high", "max"],
      models: [
        { slug: "acme/opus", label: "Opus", vendor: "anthropic", efforts: tiers },
        { slug: "acme/sol", label: "Sol", vendor: "openai", efforts: { ...tiers, max: "xhigh" } },
        { slug: "acme/kimi", label: "Kimi", vendor: null, efforts: null },
        { slug: "acme/gemini-4", label: "gemini-4", vendor: null, efforts: { low: "low" } },
        { slug: "acme/glm", label: "GLM", vendor: null, efforts: null },
      ],
      tiers: everyTier(["acme/opus", "acme/sol", "acme/kimi", "acme/gemini-4", "acme/glm"]),
    });
    // Only models the policy allows; tiers default to the four.
    for (const noTiers of [{}, { tiers: null }]) {
      expect(
        policy(
          {
            view: "simple",
            models: [{ slug: "acme/opus", label: "Opus" }, { slug: "acme/x" }],
            ...noTiers,
          },
          ["acme/opus"],
        ),
      ).toEqual({
        efforts: ["low", "medium", "high", "max"],
        models: [{ slug: "acme/opus", label: "Opus", vendor: null, efforts: null }],
        tiers: everyTier(["acme/opus"]),
      });
    }

    // The organization's tiers, in its order, each with only its own allowed models.
    const highMax = { high: "high", max: "max" };
    const opus = { slug: "acme/opus", label: "Opus", vendor: "anthropic", efforts: highMax };
    const sol = { slug: "acme/sol", label: "Sol", vendor: "openai", efforts: { high: "high" } };
    const fable = { slug: "acme/fable", label: "Fable", vendor: "anthropic", efforts: highMax };
    const haiku = { slug: "acme/haiku", label: "Haiku", vendor: "anthropic", efforts: null };
    const kimi = { slug: "acme/kimi", label: "Kimi", vendor: null, efforts: null };
    expect(
      policy(
        {
          view: "simple",
          efforts: ["max", "high", "low", "medium"],
          models: [opus, sol, fable, haiku, kimi],
          tiers: [
            { effort: "max", models: ["acme/fable", "acme/opus", "acme/fable", "acme/nope", 7] },
            { effort: "high", models: ["acme/opus", "acme/sol"] },
            // Dropped: a repeated effort, one Phi has no level for, malformed ones, an empty one,
            // and one whose only model the policy leaves out.
            { effort: "max", models: ["acme/sol"] },
            { effort: "turbo", models: ["acme/sol"] },
            { models: ["acme/sol"] },
            "low",
            { effort: "medium", models: [] },
            { effort: "low", models: ["acme/haiku"] },
          ],
        },
        ["acme/opus", "acme/sol", "acme/fable", "acme/kimi"],
      ),
    ).toEqual({
      efforts: ["max", "high"],
      // Kimi is in no tier, and Haiku not allowed.
      models: [opus, sol, fable],
      tiers: [
        { effort: "max", models: ["acme/fable", "acme/opus"] },
        { effort: "high", models: ["acme/opus", "acme/sol"] },
      ],
    });
    // Anything else is the regular picker, never a failed sign-in.
    for (const picker of [
      undefined,
      null,
      "simple",
      { view: "fancy", models: [{ slug: "acme/opus" }] },
      { models: [{ slug: "acme/opus" }] },
      { view: "simple", models: "acme/opus" },
      { view: "simple", models: [] },
      { view: "simple", models: [{ slug: "acme/opus" }] },
      // No tier with an allowed model, or tiers that are not a list.
      { view: "simple", models: [{ slug: "acme/sonnet" }], tiers: [] },
      {
        view: "simple",
        models: [{ slug: "acme/sonnet" }, { slug: "acme/opus" }],
        tiers: [{ effort: "high", models: ["acme/opus"] }],
      },
      { view: "simple", models: [{ slug: "acme/sonnet" }], tiers: "high" },
    ]) {
      expect(policy(picker, picker === null ? undefined : ["acme/sonnet"]) ?? null).toBeNull();
    }
  });

  it("reads the organization's default efforts, leaving out what it cannot use", () => {
    const tiers = { low: "low", medium: "medium", high: "high", max: "max" };
    expect(
      decodeDefaultEfforts({
        "acme/opus": { level: "high", efforts: { ...tiers, turbo: "fast", minimal: 3 } },
        "acme/sol": { level: "max", efforts: { max: "xhigh" }, future: true },
        // Dropped: no effort map, a level Phi does not have, no provider, a shell-unsafe slug,
        // and malformed entries.
        "acme/kimi": { level: "high", efforts: null },
        "acme/glm": { level: "turbo", efforts: tiers },
        opus: { level: "high", efforts: tiers },
        "acme/$(rm -rf ~)": { level: "high", efforts: tiers },
        "acme/haiku": "high",
        "acme/fable": { efforts: tiers },
      }),
    ).toEqual({
      "acme/opus": { level: "high", efforts: tiers },
      "acme/sol": { level: "max", efforts: { max: "xhigh" } },
    });
    for (const malformed of [undefined, null, "high", 7]) {
      expect(decodeDefaultEfforts(malformed)).toEqual({});
    }
    // Only allowed models; none left (or none sent) leaves the key out.
    const policy = (default_efforts: unknown) =>
      orgPolicyFromBootstrap(
        decodeBootstrap({
          status: "ready",
          person: { email: "ada@example.com" },
          policy: { phi_models: { allowed: ["acme/opus"] }, default_efforts },
        }).policy,
      );
    expect(
      policy({
        "acme/opus": { level: "high", efforts: tiers },
        "acme/sol": { level: "max", efforts: tiers },
      })?.defaultEfforts,
    ).toEqual({ "acme/opus": "high" });
    expect(policy({ "acme/sol": { level: "max", efforts: tiers } })).not.toHaveProperty(
      "defaultEfforts",
    );
    expect(policy(null)).not.toHaveProperty("defaultEfforts");
  });

  it("makes the picker's models reasoning-capable in phi's models.json, once", async () => {
    const harness = await makeHarness();
    const host = await harness.deps.host();
    const modelsPath = NodePath.join(harness.agentDir, "models.json");
    const tiers = { low: "low", medium: "medium", high: "high", max: "max" };
    const picker = {
      efforts: ["low", "medium", "high", "max"],
      models: [
        { slug: "acme/opus", label: "Opus", vendor: "anthropic", efforts: tiers },
        { slug: "acme/sol", label: "Sol", vendor: "openai", efforts: { ...tiers, max: "xhigh" } },
        { slug: "acme/haiku", label: "Haiku", vendor: "anthropic", efforts: tiers },
        { slug: "acme/kimi", label: "Kimi", vendor: null, efforts: null },
        { slug: "elsewhere/opus", label: "Other", vendor: "anthropic", efforts: tiers },
      ],
    };

    // No models.json and no bundle: phi has no `acme` here, so nothing is written.
    expect(await ensureModelPickerReasoning(host, picker)).toBe(false);
    await expect(NodeFSP.access(modelsPath)).rejects.toThrow();
    // Neither a picker nor default efforts: models.json is not even read.
    await NodeFSP.mkdir(modelsPath, { recursive: true });
    expect(await ensureModelPickerReasoning(host, null, {})).toBe(false);
    await NodeFSP.rm(modelsPath, { recursive: true });

    await NodeFSP.mkdir(harness.agentDir, { recursive: true });
    const original = {
      providers: {
        acme: {
          name: "Acme Gateway",
          baseUrl: "https://gw.example",
          models: [
            { id: "opus", contextWindow: 1_000_000, thinkingLevelMap: { minimal: null } },
            { id: "kimi" },
          ],
        },
      },
      other: true,
    };
    await NodeFSP.writeFile(modelsPath, JSON.stringify(original));
    // `haiku` only a hub model bundle defines, with its metadata.
    const bundleDir = NodePath.join(harness.agentDir, "hub", "bundles", "acme", "models", "v1");
    await NodeFSP.mkdir(NodePath.join(bundleDir, "models"), { recursive: true });
    const bundleHaiku = { id: "haiku", contextWindow: 200_000, cost: { input: 1 } };
    await NodeFSP.writeFile(
      NodePath.join(bundleDir, "models", "models.json"),
      JSON.stringify({ providers: { acme: { models: [bundleHaiku] } } }),
    );
    await NodeFSP.writeFile(
      NodePath.join(harness.agentDir, "hub", "state.json"),
      JSON.stringify({
        bundles: { "acme/gateway-models": { enabled: true, kinds: ["models"], path: bundleDir } },
      }),
    );

    expect(await ensureModelPickerReasoning(host, picker)).toBe(true);
    expect(await readJson(modelsPath)).toEqual({
      providers: {
        acme: {
          name: "Acme Gateway",
          baseUrl: "https://gw.example",
          models: [
            {
              id: "opus",
              contextWindow: 1_000_000,
              thinkingLevelMap: { minimal: null, ...tiers },
              reasoning: true,
            },
            // No effort: left as it was.
            { id: "kimi" },
            { id: "sol", reasoning: true, thinkingLevelMap: { ...tiers, max: "xhigh" } },
            { ...bundleHaiku, reasoning: true, thinkingLevelMap: tiers },
          ],
        },
      },
      other: true,
    });
    const backups = async () =>
      (await NodeFSP.readdir(harness.agentDir)).filter((name) =>
        name.startsWith("models.json.bak-p3-"),
      );
    expect(await backups()).toHaveLength(1);
    expect(await readJson(NodePath.join(harness.agentDir, (await backups())[0]!))).toEqual(
      original,
    );

    // Nothing new: no write.
    const written = (await NodeFSP.stat(modelsPath)).mtimeMs;
    const before = await NodeFSP.readFile(modelsPath, "utf8");
    expect(await ensureModelPickerReasoning(host, picker)).toBe(false);
    expect(await NodeFSP.readFile(modelsPath, "utf8")).toBe(before);
    expect((await NodeFSP.stat(modelsPath)).mtimeMs).toBe(written);

    // A changed effort updates the map and keeps one backup.
    const sol = { ...picker.models[1]!, efforts: { ...tiers, max: "max" } };
    expect(await ensureModelPickerReasoning(host, { ...picker, models: [sol] })).toBe(true);
    const models = (await readJson(modelsPath)).providers as Record<string, { models: unknown[] }>;
    expect(models.acme?.models[2]).toEqual({ id: "sol", reasoning: true, thinkingLevelMap: tiers });
    expect(await backups()).toHaveLength(1);

    // A provider only a bundle defines gets just these models, as `ensureGatewayProvider` does.
    await NodeFSP.rm(modelsPath);
    const haiku = picker.models[2]!;
    expect(await ensureModelPickerReasoning(host, { ...picker, models: [haiku] })).toBe(true);
    expect(await readJson(modelsPath)).toEqual({
      providers: {
        acme: { models: [{ ...bundleHaiku, reasoning: true, thinkingLevelMap: tiers }] },
      },
    });

    // Default efforts without the simple picker: each such model gets every level mapped.
    expect(
      await ensureModelPickerReasoning(host, null, {
        "acme/haiku": { level: "high", efforts: { high: "high", max: "max" } },
        "acme/opus": { level: "max", efforts: { high: "high", max: "max" } },
      }),
    ).toBe(true);
    expect(await readJson(modelsPath)).toEqual({
      providers: {
        acme: {
          models: [
            { ...bundleHaiku, reasoning: true, thinkingLevelMap: tiers },
            { id: "opus", reasoning: true, thinkingLevelMap: { high: "high", max: "max" } },
          ],
        },
      },
    });
  });

  it("reads both shapes of the server's default model", () => {
    expect(resolveDefaultModel({ provider: "exowatt", model: "sonnet" })).toEqual({
      phi: { provider: "exowatt", model: "sonnet" },
      p3: { instanceId: "phi", model: "exowatt/sonnet" },
    });
    expect(resolveDefaultModel({ provider: "phi", model: "exowatt/sonnet" })).toEqual({
      phi: { provider: "exowatt", model: "sonnet" },
      p3: { instanceId: "phi", model: "exowatt/sonnet" },
    });
  });

  it("keeps credentials for Phi sessions, re-uses them by hash and removes them when they go", async () => {
    fake.credentials = [{ id: "jev", env: "TYPESAFE_API_KEY", key: "ts-key-0001" }];
    const harness = await makeHarness();
    const bootstraps = () =>
      fake.requests.filter((request) => request.path === "/api/connect/bootstrap");
    await signIn(harness);

    expect(harness.secrets.get("org-sign-in-credential-jev")).toBe("ts-key-0001");
    expect(await harness.controller.phiEnvironment()).toEqual({
      ...ada,
      TYPESAFE_API_KEY: "ts-key-0001",
    });
    expect(harness.saved.value).not.toContain("ts-key-0001");

    // The server sees the hash and sends no key; this machine keeps its own.
    await harness.controller.refresh();
    const hash = NodeCrypto.createHash("sha256").update("ts-key-0001").digest("hex");
    expect(bootstraps().at(-1)?.body.credential_sha256).toEqual({ jev: hash });
    expect(harness.controller.status().error).toBeNull();
    expect(await harness.controller.phiEnvironment()).toEqual({
      ...ada,
      TYPESAFE_API_KEY: "ts-key-0001",
    });

    // A restart reads the credential back for sessions before the first sync.
    const restarted = new OrgSignInController(harness.deps);
    await restarted.init();
    expect(await restarted.phiEnvironment()).toEqual({ ...ada, TYPESAFE_API_KEY: "ts-key-0001" });
    restarted.dispose();

    // Invalid entries never reach the environment.
    fake.credentials = [
      { id: "jev", env: "TYPESAFE_API_KEY", key: "ts-key-0002" },
      { id: "evil", env: "NODE_OPTIONS", key: "--require=/tmp/x.js" },
    ];
    await harness.controller.refresh();
    expect(await harness.controller.phiEnvironment()).toEqual({
      ...ada,
      TYPESAFE_API_KEY: "ts-key-0002",
    });

    fake.credentials = [];
    await harness.controller.refresh();
    expect(harness.secrets.size).toBe(0);
    expect(await harness.controller.phiEnvironment()).toEqual(ada);

    fake.credentials = [{ id: "jev", env: "TYPESAFE_API_KEY", key: "ts-key-0003" }];
    await harness.controller.refresh();
    await harness.controller.signOut();
    expect(harness.secrets.size).toBe(0);
    expect(await harness.controller.phiEnvironment()).toEqual({});
  });

  it("keeps credentials in their own keychain items on macOS", async () => {
    fake.credentials = [{ id: "jev", env: "TYPESAFE_API_KEY", key: "ts-key-0001" }];
    const harness = await makeHarness({ platform: "darwin" });
    await signIn(harness);

    const added = harness.commands.find((entry) => entry.input?.includes('-a "jev"'));
    expect(added?.input).toContain('-s "P3 Code organization sign-in: jev"');
    expect(harness.secrets.size).toBe(0);
    expect(await harness.controller.phiEnvironment()).toEqual({
      ...ada,
      TYPESAFE_API_KEY: "ts-key-0001",
    });
    await harness.controller.signOut();
    expect(harness.keychain.has("jev")).toBe(false);
  });

  it("gives Phi the credentials the person has not set themselves", () => {
    const credentials = { TYPESAFE_API_KEY: "org", OTHER_TOKEN: "org" };
    expect(
      orgCredentialOverlay({ TYPESAFE_API_KEY: "mine", OTHER_TOKEN: "" }, credentials),
    ).toEqual({ OTHER_TOKEN: "org" });
  });

  describe("telemetry (exowatt)", () => {
    const HEADERS = "CF-Access-Client-Id=abc.access,CF-Access-Client-Secret=0123abcd";
    const otel = {
      OTEL_EXPORTER_OTLP_ENDPOINT: "https://otel.example.com",
      OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
      OTEL_EXPORTER_OTLP_HEADERS: HEADERS,
      PHI_OTEL: "1",
    };
    const enabled = {
      enabled: true,
      endpoint: "https://otel.example.com",
      protocol: "http/protobuf",
      headers: HEADERS,
    };
    const sha = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");

    it("gives Phi the org's OTel settings, re-uses the headers by hash and removes them on sign-out", async () => {
      fake.telemetry = enabled;
      const harness = await makeHarness();
      const bootstraps = () =>
        fake.requests.filter((request) => request.path === "/api/connect/bootstrap");
      await signIn(harness);

      expect(bootstraps().at(-1)?.body.telemetry_headers_sha256).toBeUndefined();
      expect(harness.secrets.get("org-sign-in-telemetry-headers")).toBe(HEADERS);
      expect(harness.saved.value).not.toContain("CF-Access-Client-Secret");
      expect(await harness.controller.phiEnvironment()).toEqual({ ...ada, ...otel });

      await harness.controller.refresh();
      expect(bootstraps().at(-1)?.body.telemetry_headers_sha256).toBe(sha(HEADERS));
      expect(harness.controller.status().error).toBeNull();
      expect(await harness.controller.phiEnvironment()).toEqual({ ...ada, ...otel });

      // A restart reads the headers back for sessions before the first sync.
      const restarted = new OrgSignInController(harness.deps);
      await restarted.init();
      expect(await restarted.phiEnvironment()).toEqual({ ...ada, ...otel });
      restarted.dispose();

      await harness.controller.signOut();
      expect(harness.secrets.size).toBe(0);
      expect(await harness.controller.phiEnvironment()).toEqual({});
    });

    it("removes everything when the server disables it, sends none, or answers 401", async () => {
      fake.telemetry = enabled;
      const harness = await makeHarness();
      await signIn(harness);

      fake.telemetry = { enabled: false };
      await harness.controller.refresh();
      expect(harness.secrets.has("org-sign-in-telemetry-headers")).toBe(false);
      expect(await harness.controller.phiEnvironment()).toEqual(ada);

      fake.telemetry = enabled;
      await harness.controller.refresh();
      expect(await harness.controller.phiEnvironment()).toEqual({ ...ada, ...otel });

      // An older P3 Cloud sends no block: inert.
      fake.telemetry = undefined;
      await harness.controller.refresh();
      expect(harness.secrets.has("org-sign-in-telemetry-headers")).toBe(false);
      expect(await harness.controller.phiEnvironment()).toEqual(ada);

      fake.telemetry = enabled;
      await harness.controller.refresh();
      fake.bootstrapStatus = 401;
      await harness.controller.refresh();
      expect(harness.secrets.size).toBe(0);
      expect(await harness.controller.phiEnvironment()).toEqual({});
    });

    it("refuses unusable settings and keeps headers without quotes or spaces", async () => {
      fake.telemetry = { ...enabled, endpoint: "http://otel.example.com" };
      const harness = await makeHarness();
      await signIn(harness);
      expect(harness.controller.status().error).toContain("unusable telemetry settings");
      expect(await harness.controller.phiEnvironment()).toEqual(ada);

      fake.telemetry = { ...enabled, headers: 'a="b" -w evil' };
      await harness.controller.refresh();
      expect(harness.controller.status().error).toContain("unusable telemetry headers");
      expect(harness.secrets.has("org-sign-in-telemetry-headers")).toBe(false);
      expect(await harness.controller.phiEnvironment()).toEqual(ada);
    });

    it("removes headers left behind without bookkeeping, at the next sync and at sign-out", async () => {
      const harness = await makeHarness();
      await signIn(harness);
      // A save whose read-back failed: the value is there, the stored sign-in knows nothing.
      harness.secrets.set("org-sign-in-telemetry-headers", HEADERS);
      await harness.controller.refresh();
      expect(harness.secrets.has("org-sign-in-telemetry-headers")).toBe(false);
      harness.secrets.set("org-sign-in-telemetry-headers", HEADERS);
      await harness.controller.signOut();
      expect(harness.secrets.has("org-sign-in-telemetry-headers")).toBe(false);
    });

    it("never caches settings a slower keychain read started with after a sync replaced them", async () => {
      fake.telemetry = enabled;
      const harness = await makeHarness();
      await signIn(harness);
      const restarted = new OrgSignInController(harness.deps);
      await restarted.init();
      // A launch reads the headers while the restart's sync moves the collector.
      fake.telemetry = { ...enabled, endpoint: "https://otel2.example.com" };
      const [early] = await Promise.all([restarted.phiEnvironment(), restarted.refresh()]);
      expect(early.OTEL_EXPORTER_OTLP_HEADERS).toBe(HEADERS);
      expect((await restarted.phiEnvironment()).OTEL_EXPORTER_OTLP_ENDPOINT).toBe(
        "https://otel2.example.com",
      );
      restarted.dispose();
    });

    it("sets only the endpoint and PHI_OTEL when the org sends no headers", async () => {
      fake.telemetry = { enabled: true, endpoint: "https://otel.example.com" };
      const harness = await makeHarness();
      await signIn(harness);
      expect(await harness.controller.phiEnvironment()).toEqual({
        ...ada,
        OTEL_EXPORTER_OTLP_ENDPOINT: "https://otel.example.com",
        PHI_OTEL: "1",
      });
    });

    it("keeps the headers in their own keychain item on macOS", async () => {
      fake.telemetry = enabled;
      const harness = await makeHarness({ platform: "darwin" });
      await signIn(harness);
      const added = harness.commands.find((entry) => entry.input?.includes('-a "otlp-headers"'));
      expect(added?.input).toContain('-s "P3 Code organization sign-in telemetry"');
      expect(harness.secrets.size).toBe(0);
      expect(await harness.controller.phiEnvironment()).toEqual({ ...ada, ...otel });
      await harness.controller.signOut();
      expect(harness.keychain.has("otlp-headers")).toBe(false);
    });

    it("never overrides OTel settings the person set: any one of them keeps all of the org's out", () => {
      expect(orgCredentialOverlay({}, otel)).toEqual(otel);
      for (const name of Object.keys(otel)) {
        expect(
          orgCredentialOverlay({ [name]: "mine" }, { ...otel, TYPESAFE_API_KEY: "org" }),
        ).toEqual({ TYPESAFE_API_KEY: "org" });
      }
      // An empty value is not a setting.
      expect(orgCredentialOverlay({ OTEL_EXPORTER_OTLP_ENDPOINT: "" }, otel)).toEqual(otel);
      // A per-signal endpoint of the person's own keeps the org's headers away from it.
      for (const signal of ["TRACES", "METRICS", "LOGS"]) {
        expect(
          orgCredentialOverlay({ [`OTEL_EXPORTER_OTLP_${signal}_ENDPOINT`]: "https://mine" }, otel),
        ).toEqual({});
      }
      // Content capture is never part of the org's variables.
      expect(Object.keys(otel).some((name) => name.startsWith("PHI_OTEL_LOG"))).toBe(false);
    });
  });

  it("moves the default only when the organization's changes, and phi's only while it is sign-in's", async () => {
    const harness = await makeHarness();
    const settingsPath = NodePath.join(harness.agentDir, "settings.json");
    const applied = () =>
      (JSON.parse(harness.saved.value!) as Record<string, unknown>).appliedDefaultModel;
    fake.defaults = { provider: "acme", model: "sonnet" };
    await signIn(harness);
    expect(harness.defaults).toEqual([["phi", "acme/sonnet", null]]);
    expect(await readJson(settingsPath)).toEqual({
      defaultProvider: "acme",
      defaultModel: "sonnet",
    });
    expect(applied()).toBe("acme/sonnet");
    // exowatt: personal-default. "Use organization default" applies what the status names.
    expect(harness.controller.status().defaultModel).toEqual({
      instanceId: "phi",
      model: "acme/sonnet",
    });

    // Unchanged at P3 Cloud: whatever the person picked since stays.
    await harness.controller.refresh();
    expect(harness.defaults).toHaveLength(1);

    fake.defaults = { provider: "acme", model: "opus" };
    await harness.controller.refresh();
    expect(harness.defaults).toEqual([
      ["phi", "acme/sonnet", null],
      ["phi", "acme/opus", "acme/sonnet"],
    ]);
    expect(await readJson(settingsPath)).toEqual({ defaultProvider: "acme", defaultModel: "opus" });
    expect(applied()).toBe("acme/opus");
    expect(harness.controller.status().defaultModel?.model).toBe("acme/opus");

    // The person's own phi default survives the next change.
    await NodeFSP.writeFile(
      settingsPath,
      JSON.stringify({ defaultProvider: "acme", defaultModel: "sol", theme: "dark" }),
    );
    fake.defaults = { provider: "acme", model: "haiku" };
    await harness.controller.refresh();
    expect(harness.defaults.at(-1)).toEqual(["phi", "acme/haiku", "acme/opus"]);
    expect(await readJson(settingsPath)).toEqual({
      defaultProvider: "acme",
      defaultModel: "sol",
      theme: "dark",
    });
    expect(applied()).toBe("acme/haiku");
  });

  // exowatt: next-prompt chips are on by default for people who sign in with P3 Cloud.
  it("turns on prompt suggestions once per machine, and never while access is pending", async () => {
    const enabled: string[] = [];
    const pending = await makeHarness();
    fake.tier = "staff";
    const pendingController = new OrgSignInController({
      ...pending.deps,
      enablePromptSuggestions: async () => {
        enabled.push("pending");
      },
    });
    await signIn({ ...pending, controller: pendingController });
    expect(enabled).toEqual([]);
    pendingController.dispose();

    fake.tier = "engineer";
    const harness = await makeHarness();
    const controller = new OrgSignInController({
      ...harness.deps,
      enablePromptSuggestions: async () => {
        enabled.push("ready");
      },
    });
    await signIn({ ...harness, controller });
    expect(enabled).toEqual(["ready"]);
    expect(JSON.parse(harness.saved.value!)).toMatchObject({ enabledPromptSuggestions: true });

    // A person who then turns them off keeps them off: later syncs and a new sign-in skip it.
    await controller.refresh();
    await controller.signOut();
    await controller.start();
    await waitFor(controller, settled);
    expect(controller.status().phase).toBe("ready");
    expect(enabled).toEqual(["ready"]);
    controller.dispose();
  });

  it("applies the organization's default once to a sign-in stored before P3 recorded it", async () => {
    const first = await makeHarness();
    await signIn(first);
    first.controller.dispose();
    const { appliedDefaultModel, ...old } = JSON.parse(first.saved.value!) as Record<
      string,
      unknown
    >;
    expect(appliedDefaultModel).toBe("acme/opus");
    const second = await makeHarness({ stored: JSON.stringify(old) });
    const settingsPath = NodePath.join(second.agentDir, "settings.json");
    await NodeFSP.mkdir(second.agentDir, { recursive: true });
    await NodeFSP.writeFile(
      settingsPath,
      JSON.stringify({ defaultProvider: "exowatt", defaultModel: "sol" }),
    );
    await second.controller.init();
    await second.controller.refresh();
    await second.controller.refresh();
    expect(second.defaults).toEqual([["phi", "acme/opus", null]]);
    // Without a record P3 cannot tell sign-in wrote phi's default, so it stays.
    expect(await readJson(settingsPath)).toEqual({
      defaultProvider: "exowatt",
      defaultModel: "sol",
    });
    expect(JSON.parse(second.saved.value!)).toMatchObject({ appliedDefaultModel: "acme/opus" });
    second.controller.dispose();
  });

  it("starts new threads on a new organization default, moving project defaults that kept the old one", () => {
    const phi = ProviderInstanceId.make("phi");
    const opus = { instanceId: phi, model: "acme/opus" };
    const settings = {
      projectSettingsOverrides: {
        [ProjectId.make("kept-old")]: {
          defaultModelSelection: { instanceId: phi, model: "acme/sonnet" },
          defaultRuntimeMode: "auto" as const,
        },
        [ProjectId.make("own-pick")]: {
          defaultModelSelection: { instanceId: phi, model: "acme/sol" },
        },
        [ProjectId.make("other-instance")]: {
          defaultModelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "acme/sonnet",
          },
        },
        [ProjectId.make("no-model")]: { newWorktreesStartFromOrigin: true },
      },
    };
    expect(orgDefaultModelPatch(settings, opus, "acme/sonnet")).toEqual({
      defaultModelSelection: opus,
      defaultModelSelectionSource: "organization",
      projectSettingsOverrides: {
        "kept-old": { defaultModelSelection: opus, defaultRuntimeMode: "auto" },
      },
    });
    // No record of the old default: only P3's own default moves.
    expect(orgDefaultModelPatch(settings, opus, null)).toEqual({
      defaultModelSelection: opus,
      defaultModelSelectionSource: "organization",
    });
    // exowatt: personal-default. A default the person set stays; project defaults still move.
    expect(
      orgDefaultModelPatch(
        { ...settings, defaultModelSelectionSource: "person" },
        opus,
        "acme/sonnet",
      ),
    ).toEqual({
      projectSettingsOverrides: {
        "kept-old": { defaultModelSelection: opus, defaultRuntimeMode: "auto" },
      },
    });
    expect(
      orgDefaultModelPatch({ ...settings, defaultModelSelectionSource: "person" }, opus, null),
    ).toEqual({});
  });

  it("restores a stored sign-in on launch and refreshes it", async () => {
    fake.avatarUrl = "javascript:alert(1)";
    const first = await makeHarness();
    await signIn(first);
    first.controller.dispose();
    const second = await makeHarness({ stored: first.saved.value });
    await second.controller.init();
    expect(second.controller.status()).toMatchObject({
      phase: "ready",
      person: { displayName: "Ada Lovelace", avatarUrl: null },
      tier: "engineer",
    });
    const before = fake.requests.length;
    await waitFor(second.controller, () => fake.requests.length > before);
    second.controller.dispose();
  });
});

/** What a browser already signed in to the sign-in server does with the authorize URL. */
async function browse(authorizeUrl: string, edit?: (callback: URL) => void) {
  const redirect = await fetch(authorizeUrl, { redirect: "manual" });
  expect(redirect.status).toBe(302);
  const callback = new URL(redirect.headers.get("location")!);
  edit?.(callback);
  const page = await fetch(callback);
  return { status: page.status, text: await page.text() };
}

const listening = (url: string) =>
  fetch(url).then(
    () => true,
    () => false,
  );

const redirectUriOf = (status: OrgSignInStatus) =>
  new URL(status.verifyUrl!).searchParams.get("redirect_uri")!;

describe("OrgSignInController one-click sign-in", () => {
  beforeEach(() => {
    fake.authorizeUrl = `${fake.url}/api/auth/loopback`;
  });

  it("signs in when the browser comes straight back with a code only this machine redeems", async () => {
    const harness = await makeHarness();
    await harness.controller.init();
    const waiting = await harness.controller.start({ loopback: true });

    expect(waiting).toMatchObject({ phase: "waiting", flow: "browser", userCode: null });
    const authorize = new URL(waiting.verifyUrl!);
    expect(`${authorize.origin}${authorize.pathname}`).toBe(fake.authorizeUrl);
    const params = Object.fromEntries(authorize.searchParams);
    expect(params).toMatchObject({
      response_type: "code",
      code_challenge_method: "S256",
      device_name: "P3 Code on test",
      device_id: "device-1",
    });
    expect(params.redirect_uri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(params.state).toMatch(/^[\w-]{43}$/);
    expect(params.code_challenge).toMatch(/^[\w-]{43}$/);

    // A callback without this sign-in's state is refused and changes nothing.
    const forged = await browse(waiting.verifyUrl!, (callback) =>
      callback.searchParams.set("state", "x".repeat(43)),
    );
    expect(forged.status).toBe(400);
    expect(forged.text).toContain("not from this P3 Code");
    expect(harness.controller.status().phase).toBe("waiting");

    // The per-IP limit trips once: the unused code is traded again.
    fake.exchangeSlowDowns = 1;
    const done = waitFor(harness.controller, settled);
    const page = await browse(waiting.verifyUrl!);
    expect(page.status).toBe(200);
    expect(page.text).toContain("P3 Code is connected");
    // Self-contained: nothing to load, nothing to run.
    expect(page.text).not.toMatch(/<script|<link|src=|href=/);
    expect(await done).toMatchObject({
      phase: "ready",
      person: { email: "ada@example.com" },
      error: null,
    });
    expect(harness.controller.status()).not.toHaveProperty("flow");
    // The device poll endpoint redeemed the code with the verifier; no code was polled.
    const exchange = expect.objectContaining({
      body: {
        grant_type: "authorization_code",
        code: "p3l_2",
        code_verifier: expect.stringMatching(/^[\w-]{43}$/),
        redirect_uri: params.redirect_uri,
      },
    });
    const polls = fake.requests.filter((request) => request.path === "/api/auth/device/poll");
    expect(polls).toEqual([exchange, exchange]);
    expect(await listening(params.redirect_uri!)).toBe(false);
    expect(harness.saved.value).toContain(FAKE_CONNECT_TOKEN);
  });

  it("uses a code with a server without one-click, another origin's authorize URL, or a remote client", async () => {
    const harness = await makeHarness();
    await harness.controller.init();
    fake.pendingPolls = 1_000;
    for (const authorizeUrl of [undefined, "https://elsewhere.example/api/auth/loopback"]) {
      fake.authorizeUrl = authorizeUrl;
      expect(await harness.controller.start({ loopback: true })).toMatchObject({
        phase: "waiting",
        flow: "code",
        userCode: "ABCD-EFGH",
        verifyUrl: `${fake.url}/connect?code=ABCD-EFGH`,
      });
    }
    fake.authorizeUrl = `${fake.url}/api/auth/loopback`;
    expect(await harness.controller.start({})).toMatchObject({ flow: "code" });
    fake.pendingPolls = 0;
    expect((await waitFor(harness.controller, settled)).phase).toBe("ready");
  });

  it("switches to the code device/start began when the person asks for one", async () => {
    const harness = await makeHarness();
    await harness.controller.init();
    const browser = await harness.controller.start({ loopback: true });

    const code = await harness.controller.start({ loopback: false });

    expect(code).toMatchObject({
      phase: "waiting",
      flow: "code",
      userCode: "ABCD-EFGH",
      verifyUrl: `${fake.url}/connect?code=ABCD-EFGH`,
    });
    expect(
      fake.requests.filter((request) => request.path === "/api/auth/device/start"),
    ).toHaveLength(1);
    expect(await listening(redirectUriOf(browser))).toBe(false);
    expect((await waitFor(harness.controller, settled)).phase).toBe("ready");
  });

  it("stops listening on cancel and when the browser takes too long", async () => {
    const harness = await makeHarness();
    await harness.controller.init();
    const cancelled = await harness.controller.start({ loopback: true });
    expect((await harness.controller.cancel()).phase).toBe("signed-out");
    expect(await listening(redirectUriOf(cancelled))).toBe(false);

    const controller = new OrgSignInController({ ...harness.deps, browserTimeoutMs: 10 });
    await controller.init();
    const timedOut = await controller.start({ loopback: true });
    expect(await waitFor(controller, (status) => status.phase === "signed-out")).toMatchObject({
      error: "Signing in took too long. Try again, or use a code instead.",
      verifyUrl: null,
    });
    expect(await listening(redirectUriOf(timedOut))).toBe(false);
    expect(fake.requests.some((request) => request.path === "/api/auth/device/poll")).toBe(false);
  });

  it("ends the sign-in, in P3 and in the browser, when it is refused or the code is not accepted", async () => {
    const harness = await makeHarness();
    await harness.controller.init();
    fake.authorizeError = "access_denied";
    const denied = await browse(
      (await harness.controller.start({ loopback: true })).verifyUrl!,
      (callback) => callback.searchParams.set("error_description", "<script>alert(1)</script>"),
    );
    expect(denied.status).toBe(400);
    expect(denied.text).toContain("The sign-in was denied.");
    // The server's own description is untrusted: never on the page.
    expect(denied.text).not.toContain("alert(1)");
    expect(harness.controller.status()).toMatchObject({
      phase: "signed-out",
      error: "The sign-in was denied.",
    });

    fake.authorizeError = null;
    const waiting = await harness.controller.start({ loopback: true });
    const rejected = await browse(waiting.verifyUrl!, (callback) =>
      callback.searchParams.set("code", "p3l_unknown"),
    );
    expect(rejected.status).toBe(400);
    expect(rejected.text).toContain("The sign-in expired or was already used.");
    expect(harness.controller.status()).toMatchObject({
      phase: "signed-out",
      person: null,
      error: "The sign-in expired or was already used.",
    });
    expect(await listening(redirectUriOf(waiting))).toBe(false);
    expect(harness.saved.value).toBeNull();
  });
});
