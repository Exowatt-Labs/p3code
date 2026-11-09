// @effect-diagnostics nodeBuiltinImport:off - drives the sign-in against a temporary home directory.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { OrgSignInStatus } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";

import {
  FAKE_CONNECT_TOKEN,
  type FakeConnectServer,
  startFakeConnectServer,
} from "./fakeConnectServer.testkit.ts";
import {
  BUILT_IN_ORG_SIGN_IN,
  OrgSignInController,
  type OrgSignInControllerDeps,
  resolveOrgSignInServer,
} from "./OrgSignInController.ts";
import { orgCredentialOverlay } from "./OrgSignInEnvironment.ts";
import { keychainKeyRef, type OrgSignInHost, resolveDefaultModel } from "./orgSignInMachine.ts";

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
  readonly defaults: Array<[string, string]>;
  readonly phiPaths: string[];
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
    setDefaultModel: async (instanceId, model) => {
      defaults.push([instanceId, model]);
    },
    randomId: () => "device-1",
    log: () => undefined,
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
      person: { email: "ada@example.com", displayName: "Ada Lovelace" },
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
    expect(harness.defaults).toEqual([["phi", "acme/opus"]]);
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
    const harness = await makeHarness();
    const status = await signIn(harness);

    expect(status).toMatchObject({
      phase: "pending-approval",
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

  it("sign out revokes on the server, keeps the person's own hub login and backs up their key", async () => {
    const harness = await makeHarness();
    await NodeFSP.mkdir(harness.agentDir, { recursive: true });
    const ownHub = { url: "https://hub.example.com", token: `phk_${"b".repeat(40)}` };
    await NodeFSP.writeFile(NodePath.join(harness.agentDir, "hub.json"), JSON.stringify(ownHub));
    await NodeFSP.writeFile(
      NodePath.join(harness.agentDir, "auth.json"),
      JSON.stringify({
        acme: { type: "api_key", key: "sk-their-own" },
        other: { type: "api_key", key: "x" },
      }),
    );
    await signIn(harness);
    const backups = (await NodeFSP.readdir(harness.agentDir)).filter((name) =>
      name.startsWith("auth.json.bak-p3-sign-in-"),
    );
    expect(backups).toHaveLength(1);

    const status = await harness.controller.signOut();

    expect(status.phase).toBe("signed-out");
    expect(status.error).toBeNull();
    const signout = fake.requests.find((request) => request.path === "/api/connect/signout");
    expect(signout).toMatchObject({
      authorization: `Bearer ${FAKE_CONNECT_TOKEN}`,
      body: { device_id: "device-1" },
    });
    expect(await readJson(NodePath.join(harness.agentDir, "hub.json"))).toEqual(ownHub);
    expect(await readJson(NodePath.join(harness.agentDir, "auth.json"))).toEqual({
      other: { type: "api_key", key: "x" },
    });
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
    expect(await harness.controller.phiEnvironment()).toEqual({ TYPESAFE_API_KEY: "ts-key-0001" });
    expect(harness.saved.value).not.toContain("ts-key-0001");

    // The server sees the hash and sends no key; this machine keeps its own.
    await harness.controller.refresh();
    const hash = NodeCrypto.createHash("sha256").update("ts-key-0001").digest("hex");
    expect(bootstraps().at(-1)?.body.credential_sha256).toEqual({ jev: hash });
    expect(harness.controller.status().error).toBeNull();
    expect(await harness.controller.phiEnvironment()).toEqual({ TYPESAFE_API_KEY: "ts-key-0001" });

    // A restart reads the credential back for sessions before the first sync.
    const restarted = new OrgSignInController(harness.deps);
    await restarted.init();
    expect(await restarted.phiEnvironment()).toEqual({ TYPESAFE_API_KEY: "ts-key-0001" });
    restarted.dispose();

    // Invalid entries never reach the environment.
    fake.credentials = [
      { id: "jev", env: "TYPESAFE_API_KEY", key: "ts-key-0002" },
      { id: "evil", env: "NODE_OPTIONS", key: "--require=/tmp/x.js" },
    ];
    await harness.controller.refresh();
    expect(await harness.controller.phiEnvironment()).toEqual({ TYPESAFE_API_KEY: "ts-key-0002" });

    fake.credentials = [];
    await harness.controller.refresh();
    expect(harness.secrets.size).toBe(0);
    expect(await harness.controller.phiEnvironment()).toEqual({});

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
    expect(await harness.controller.phiEnvironment()).toEqual({ TYPESAFE_API_KEY: "ts-key-0001" });
    await harness.controller.signOut();
    expect(harness.keychain.has("jev")).toBe(false);
  });

  it("gives Phi the credentials the person has not set themselves", () => {
    const credentials = { TYPESAFE_API_KEY: "org", OTHER_TOKEN: "org" };
    expect(
      orgCredentialOverlay({ TYPESAFE_API_KEY: "mine", OTHER_TOKEN: "" }, credentials),
    ).toEqual({ OTHER_TOKEN: "org" });
  });

  it("restores a stored sign-in on launch and refreshes it", async () => {
    const first = await makeHarness();
    await signIn(first);
    first.controller.dispose();
    const second = await makeHarness({ stored: first.saved.value });
    await second.controller.init();
    expect(second.controller.status()).toMatchObject({ phase: "ready", tier: "engineer" });
    const before = fake.requests.length;
    await waitFor(second.controller, () => fake.requests.length > before);
    second.controller.dispose();
  });
});
