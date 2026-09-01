// @effect-diagnostics nodeBuiltinImport:off - the probe suite runs the generated remote probe through the local node binary.
import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { afterAll } from "vite-plus/test";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";

import {
  EXOWATT_STOCK_REMOTE_SERVER_CODE,
  isExowattStockRemoteServerError,
} from "@t3tools/contracts";

import { SshLaunchError } from "./errors.ts";
import {
  buildExowattRemoteInstallScript,
  buildExowattRemoteProbeScript,
  buildExowattRemoteUploadScript,
  decideExowattRemotePreparation,
  EXOWATT_REMOTE_SERVER_INSTALL_SENTINEL,
  EXOWATT_REMOTE_SERVER_ROOT,
  EXOWATT_REMOTE_STOP_STOCK_SERVER_SCRIPT,
  type ExowattRemoteProbeResult,
  type ExowattRemoteServerPackageSource,
  isExowattServerCommand,
  makeExowattPrepareRemoteRunner,
  stopExowattRemoteStockServer,
} from "./exowattRemoteServer.ts";

const TEST_NODE_ENGINE_RANGE = "^22.16 || ^23.11 || >=24.10";
const TEST_SHA256 = "a".repeat(64);
const TEST_VERSION = "0.0.37";

const target = {
  alias: "devbox",
  hostname: "devbox.example.com",
  username: "julius",
  port: 2222,
} as const;

const baseProbe: ExowattRemoteProbeResult = {
  node: true,
  nodeVersion: "22.16.0",
  home: "/home/julius",
  installed: false,
  entryPath: `/home/julius/${EXOWATT_REMOTE_SERVER_ROOT}/versions/${TEST_VERSION}/node_modules/t3/dist/bin.mjs`,
  phiPath: "/home/julius/.npm-global/bin/phi",
  phiVersion: "0.83.0",
  externalServer: null,
};

describe("exowatt remote server decision", () => {
  it("passes through when the remote has no node so upstream reports it", () => {
    const decision = decideExowattRemotePreparation({ target, probe: { node: false } });
    assert.deepStrictEqual(decision, { kind: "passthrough", reason: "node-missing" });
  });

  it("installs when phi is present and the pinned build is missing", () => {
    const decision = decideExowattRemotePreparation({ target, probe: baseProbe });
    assert.equal(decision.kind, "install");
  });

  it("reuses the pinned build when its checksum sentinel matches", () => {
    const decision = decideExowattRemotePreparation({
      target,
      probe: { ...baseProbe, installed: true },
    });
    assert.deepStrictEqual(decision, { kind: "ready", entryPath: baseProbe.entryPath ?? "" });
  });

  it("fails clearly when phi is missing from the remote login PATH", () => {
    const decision = decideExowattRemotePreparation({
      target,
      probe: { ...baseProbe, phiPath: "" },
    });
    assert.equal(decision.kind, "fail");
    if (decision.kind !== "fail") return;
    assert.include(decision.message, "julius@devbox");
    assert.include(decision.message, "'phi'");
    assert.include(decision.message, "pi-coding-agent");
  });

  it("refuses to reuse a stock t3 service that already owns ~/.t3", () => {
    const decision = decideExowattRemotePreparation({
      target,
      probe: {
        ...baseProbe,
        externalServer: {
          pid: 4242,
          port: 3773,
          command: "node /home/julius/.npm/_npx/abc/node_modules/t3/dist/bin.mjs serve --port 3773",
        },
      },
    });
    assert.equal(decision.kind, "fail");
    if (decision.kind !== "fail") return;
    assert.include(decision.message, "stock T3 Code server");
    assert.include(decision.message, "pid 4242, port 3773");
    assert.include(decision.message, "systemctl --user disable --now t3code.service");
    // The renderer keys its one-click "stop the stock service" action off this token.
    assert.isTrue(isExowattStockRemoteServerError(decision.message));
    assert.include(decision.message, `[${EXOWATT_STOCK_REMOTE_SERVER_CODE}]`);
  });

  it("lets upstream restart a stock server that a desktop launched itself", () => {
    const decision = decideExowattRemotePreparation({
      target,
      probe: {
        ...baseProbe,
        externalServer: {
          pid: 4242,
          command: "node /home/julius/.npm/_npx/abc/node_modules/t3/dist/bin.mjs serve",
          managed: true,
        },
      },
    });
    assert.equal(decision.kind, "install");
  });

  it("accepts a running P3 server as the external server", () => {
    const decision = decideExowattRemotePreparation({
      target,
      probe: {
        ...baseProbe,
        installed: true,
        externalServer: { pid: 77, port: 3773, command: `node ${baseProbe.entryPath} serve` },
      },
    });
    assert.equal(decision.kind, "ready");
    assert.isTrue(isExowattServerCommand(`node ${baseProbe.entryPath} serve`));
    assert.isTrue(isExowattServerCommand("t3 0.0.37-exowatt.12 serve"));
    assert.isFalse(isExowattServerCommand("node /usr/lib/node_modules/t3/dist/bin.mjs serve"));
  });
});

describe("exowatt remote server scripts", () => {
  it("quotes the version and checksum into the probe and reuses the node env helper", () => {
    const script = buildExowattRemoteProbeScript({
      version: TEST_VERSION,
      sha256: TEST_SHA256,
      runner: { nodeEngineRange: TEST_NODE_ENGINE_RANGE },
    });
    assert.include(script, "ensure_remote_node_path() {");
    assert.include(script, `node - '${TEST_VERSION}' '${TEST_SHA256}' <<'NODE'`);
    assert.include(script, `printf '{"node":false}\\n'`);
    assert.notInclude(script, "@@");
  });

  it("verifies the checksum before installing and installs into a per-version dir", () => {
    const script = buildExowattRemoteInstallScript({
      version: TEST_VERSION,
      sha256: TEST_SHA256,
      archiveName: `t3-${TEST_VERSION}.tgz`,
      runner: { nodeEngineRange: TEST_NODE_ENGINE_RANGE },
    });
    assert.include(script, `P3_ROOT="$HOME/${EXOWATT_REMOTE_SERVER_ROOT}"`);
    assert.include(script, `TGZ="$P3_ROOT/incoming/t3-${TEST_VERSION}.tgz"`);
    assert.include(script, `if [ "$ACTUAL_SHA256" != '${TEST_SHA256}' ]; then`);
    assert.include(script, 'npm install --prefix "$STAGING" --no-fund --no-audit "$TGZ"');
    assert.include(script, `>"$STAGING/${EXOWATT_REMOTE_SERVER_INSTALL_SENTINEL}"`);
    assert.isBelow(script.indexOf("ACTUAL_SHA256="), script.indexOf("npm install"));
    assert.notInclude(script, "@@");
  });

  it("writes the upload atomically", () => {
    const script = buildExowattRemoteUploadScript({ archiveName: "t3-0.0.37.tgz" });
    assert.include(script, `INCOMING="$HOME/${EXOWATT_REMOTE_SERVER_ROOT}/incoming"`);
    assert.include(script, 'cat >"$INCOMING/t3-0.0.37.tgz.part"');
    assert.include(script, 'mv -f "$INCOMING/t3-0.0.37.tgz.part" "$INCOMING/t3-0.0.37.tgz"');
  });
});

describe("exowatt remote probe (executed)", () => {
  const tempHomes: string[] = [];
  afterAll(() => {
    for (const home of tempHomes) NodeFS.rmSync(home, { recursive: true, force: true });
  });

  function makeHome(): string {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "p3-remote-probe-"));
    tempHomes.push(home);
    return home;
  }

  function runProbe(home: string, extraPath: string) {
    const script = buildExowattRemoteProbeScript({
      version: TEST_VERSION,
      sha256: TEST_SHA256,
      runner: { nodeEngineRange: TEST_NODE_ENGINE_RANGE },
    });
    const nodeDir = NodePath.dirname(process.execPath);
    const result = NodeChildProcess.spawnSync("sh", ["-s"], {
      input: script,
      encoding: "utf8",
      env: { HOME: home, PATH: [extraPath, nodeDir, "/usr/bin", "/bin"].join(":") },
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "{}") as ExowattRemoteProbeResult;
  }

  it("reports a bare host as needing install with no phi", () => {
    const home = makeHome();
    const probe = runProbe(home, NodePath.join(home, "empty-bin"));
    assert.equal(probe.node, true);
    assert.equal(probe.installed, false);
    assert.equal(probe.phiPath, "");
    assert.equal(probe.externalServer, null);
    assert.equal(
      probe.entryPath,
      NodePath.join(
        home,
        EXOWATT_REMOTE_SERVER_ROOT,
        "versions",
        TEST_VERSION,
        "node_modules/t3/dist/bin.mjs",
      ),
    );
  });

  it("detects phi, a matching install sentinel, and a managed server", () => {
    const home = makeHome();
    const bin = NodePath.join(home, "bin");
    NodeFS.mkdirSync(bin, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(bin, "phi"), "#!/bin/sh\necho 0.83.0\n", { mode: 0o755 });

    const versionDir = NodePath.join(home, EXOWATT_REMOTE_SERVER_ROOT, "versions", TEST_VERSION);
    NodeFS.mkdirSync(NodePath.join(versionDir, "node_modules/t3/dist"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(versionDir, "node_modules/t3/dist/bin.mjs"), "");
    NodeFS.writeFileSync(
      NodePath.join(versionDir, EXOWATT_REMOTE_SERVER_INSTALL_SENTINEL),
      `${TEST_SHA256}\n`,
    );

    // Point the shared runtime file at this test process and mark it managed
    // by an ssh-launch state dir, exactly as upstream's launch script does.
    NodeFS.mkdirSync(NodePath.join(home, ".t3/userdata"), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(home, ".t3/userdata/server-runtime.json"),
      JSON.stringify({ pid: process.pid, port: 3773 }),
    );
    const stateDir = NodePath.join(home, ".t3/ssh-launch/abc123");
    NodeFS.mkdirSync(stateDir, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(stateDir, "pid"), `${String(process.pid)}\n`);
    NodeFS.writeFileSync(NodePath.join(stateDir, "managed"), "managed\n");

    const probe = runProbe(home, bin);
    assert.equal(probe.installed, true);
    assert.equal(probe.phiPath, NodePath.join(bin, "phi"));
    assert.equal(probe.phiVersion, "0.83.0");
    assert.equal(probe.externalServer?.pid, process.pid);
    assert.equal(probe.externalServer?.port, 3773);
    assert.equal(probe.externalServer?.managed, true);
    assert.isString(probe.externalServer?.command);
  });

  it("treats a stale sentinel from another build as not installed", () => {
    const home = makeHome();
    const versionDir = NodePath.join(home, EXOWATT_REMOTE_SERVER_ROOT, "versions", TEST_VERSION);
    NodeFS.mkdirSync(NodePath.join(versionDir, "node_modules/t3/dist"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(versionDir, "node_modules/t3/dist/bin.mjs"), "");
    NodeFS.writeFileSync(
      NodePath.join(versionDir, EXOWATT_REMOTE_SERVER_INSTALL_SENTINEL),
      `${"b".repeat(64)}\n`,
    );
    const probe = runProbe(home, NodePath.join(home, "empty-bin"));
    assert.equal(probe.installed, false);
  });
});

describe("exowatt prepareRemoteRunner", () => {
  const source: ExowattRemoteServerPackageSource = {
    version: TEST_VERSION,
    sha256: TEST_SHA256,
    archiveName: `t3-${TEST_VERSION}.tgz`,
    read: Effect.succeed(new Uint8Array([1, 2, 3, 4])),
  };
  const runner = { packageSpec: "t3@0.0.37", nodeEngineRange: TEST_NODE_ENGINE_RANGE } as const;
  const entryPath = baseProbe.entryPath ?? "";

  const makeProcess = (stdout: string) => {
    const stdoutStream = Stream.make(new TextEncoder().encode(stdout));
    return ChildProcessSpawner.makeHandle({
      pid: ChildProcessSpawner.ProcessId(123),
      stdout: stdoutStream,
      stderr: Stream.empty,
      all: stdoutStream,
      exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
      isRunning: Effect.succeed(false),
      kill: () => Effect.void,
      stdin: Sink.drain,
      getInputFd: () => Sink.drain,
      getOutputFd: () => Stream.empty,
      unref: Effect.succeed(Effect.void),
    });
  };

  function commandArgs(command: ChildProcess.Command): ReadonlyArray<string> {
    return command._tag === "StandardCommand" ? command.args : [];
  }

  // runSshCommand hands stdin to the spawner as a stream on the command itself.
  const collectStdin = (command: ChildProcess.Command | undefined) =>
    Effect.gen(function* () {
      if (command === undefined || command._tag !== "StandardCommand") return new Uint8Array();
      const stdin: unknown = command.options.stdin;
      if (typeof stdin !== "object" || stdin === null || !("stream" in stdin)) {
        return new Uint8Array();
      }
      const chunks = yield* Stream.runCollect(stdin.stream as Stream.Stream<Uint8Array>);
      return new Uint8Array(chunks.flatMap((chunk) => Array.from(chunk)));
    });

  function makeSpawner(responses: ReadonlyArray<string>) {
    const spawned: Array<ReadonlyArray<string>> = [];
    const commands: Array<ChildProcess.Command> = [];
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.sync(() => {
        spawned.push(commandArgs(command));
        commands.push(command);
        return makeProcess(responses[spawned.length - 1] ?? "");
      }),
    );
    return {
      spawned,
      commands,
      layer: Layer.merge(
        NodeServices.layer,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
      ),
    };
  }

  it.effect("returns the installed entry as nodeScriptPath without uploading", () => {
    const spawner = makeSpawner([`${JSON.stringify({ ...baseProbe, installed: true })}\n`]);
    return Effect.gen(function* () {
      const prepared = yield* makeExowattPrepareRemoteRunner(source)(target, runner, {});
      assert.deepStrictEqual(prepared, { ...runner, nodeScriptPath: entryPath });
      assert.equal(spawner.spawned.length, 1);
      assert.deepEqual(spawner.spawned[0]?.slice(-3), ["sh", "-l", "-s"]);
    }).pipe(Effect.provide(spawner.layer));
  });

  it.effect("uploads the tarball bytes then installs when the build is missing", () => {
    const spawner = makeSpawner([
      `${JSON.stringify(baseProbe)}\n`,
      "",
      `${JSON.stringify({ installed: true, entryPath })}\n`,
    ]);
    return Effect.gen(function* () {
      const prepared = yield* makeExowattPrepareRemoteRunner(source)(target, runner, {});
      assert.deepStrictEqual(prepared, { ...runner, nodeScriptPath: entryPath });
      assert.equal(spawner.spawned.length, 3);
      const uploadArgs = spawner.spawned[1] ?? [];
      assert.equal(uploadArgs.at(-2), "-c");
      assert.include(uploadArgs.at(-1) ?? "", `t3-${TEST_VERSION}.tgz.part`);
      assert.deepStrictEqual(Array.from(yield* collectStdin(spawner.commands[1])), [1, 2, 3, 4]);
      const installScript = new TextDecoder().decode(yield* collectStdin(spawner.commands[2]));
      assert.include(installScript, `'${TEST_SHA256}'`);
      assert.include(installScript, "npm install --prefix");
    }).pipe(Effect.provide(spawner.layer));
  });

  it.effect("keeps upstream's runner when the remote has no node", () => {
    const spawner = makeSpawner(['{"node":false}\n']);
    return Effect.gen(function* () {
      const prepared = yield* makeExowattPrepareRemoteRunner(source)(target, runner, {});
      assert.deepStrictEqual(prepared, runner);
      assert.equal(spawner.spawned.length, 1);
    }).pipe(Effect.provide(spawner.layer));
  });

  it.effect("fails before uploading when phi is missing", () => {
    const spawner = makeSpawner([`${JSON.stringify({ ...baseProbe, phiPath: "" })}\n`]);
    return Effect.gen(function* () {
      const error = yield* Effect.flip(makeExowattPrepareRemoteRunner(source)(target, runner, {}));
      assert.instanceOf(error, SshLaunchError);
      assert.include(error.message, "no 'phi' on PATH");
      assert.equal(spawner.spawned.length, 1);
    }).pipe(Effect.provide(spawner.layer));
  });

  it.effect("rejects malformed package metadata before touching the remote", () => {
    const spawner = makeSpawner([]);
    return Effect.gen(function* () {
      const error = yield* Effect.flip(
        makeExowattPrepareRemoteRunner({ ...source, sha256: "nope" })(target, runner, {}),
      );
      assert.instanceOf(error, SshLaunchError);
      assert.equal(spawner.spawned.length, 0);
    }).pipe(Effect.provide(spawner.layer));
  });

  it.effect("stops the stock server over a plain sh session and decodes the report", () => {
    const spawner = makeSpawner(['{"service":"disabled","stoppedPids":[4242]}\n']);
    return Effect.gen(function* () {
      const result = yield* stopExowattRemoteStockServer(target, {});
      assert.deepStrictEqual(result, { service: "disabled", stoppedPids: [4242] });
      assert.equal(spawner.spawned.length, 1);
      assert.deepEqual(spawner.spawned[0]?.slice(-2), ["sh", "-s"]);
      const script = new TextDecoder().decode(yield* collectStdin(spawner.commands[0]));
      assert.equal(script, EXOWATT_REMOTE_STOP_STOCK_SERVER_SCRIPT);
    }).pipe(Effect.provide(spawner.layer));
  });

  it.effect("fails with the host named when the stop report is unreadable", () => {
    const spawner = makeSpawner(["Failed to connect to bus\n"]);
    return Effect.gen(function* () {
      const error = yield* Effect.flip(stopExowattRemoteStockServer(target, {}));
      assert.instanceOf(error, SshLaunchError);
      assert.include(error.message, "stopping the stock T3 Code server");
      assert.include(error.message, "julius@");
    }).pipe(Effect.provide(spawner.layer));
  });
});

describe("exowatt stop stock server script (executed)", () => {
  const stopScript = EXOWATT_REMOTE_STOP_STOCK_SERVER_SCRIPT;

  function makeStopHome(systemctlBody: string) {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "p3-stop-"));
    const bin = NodePath.join(home, "bin");
    NodeFS.mkdirSync(bin);
    NodeFS.writeFileSync(NodePath.join(bin, "systemctl"), `#!/bin/sh\n${systemctlBody}\n`, {
      mode: 0o755,
    });
    return { home, env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` } };
  }

  it("disables the systemd unit when present and never touches the stock runtime on disk", () => {
    const calls = NodePath.join(NodeOS.tmpdir(), `p3-stop-calls-${String(process.pid)}`);
    NodeFS.rmSync(calls, { force: true });
    // Fake systemctl: the unit exists; record every invocation.
    const { home, env } = makeStopHome(`printf '%s\\n' "$*" >>${JSON.stringify(calls)}\nexit 0`);
    const runtimeDir = NodePath.join(home, ".t3", "runtime", "versions", "0.0.36");
    NodeFS.mkdirSync(runtimeDir, { recursive: true });
    try {
      const output = NodeChildProcess.execFileSync("sh", ["-s"], {
        input: stopScript,
        env,
        encoding: "utf8",
      });
      assert.deepStrictEqual(JSON.parse(output.trim()), { service: "disabled", stoppedPids: [] });
      assert.include(NodeFS.readFileSync(calls, "utf8"), "--user disable --now t3code.service");
      assert.isTrue(NodeFS.existsSync(runtimeDir));
    } finally {
      NodeFS.rmSync(home, { recursive: true, force: true });
      NodeFS.rmSync(calls, { force: true });
    }
  });

  it("reports an absent unit on a host without the service", () => {
    // `systemctl --user cat` fails when the unit is not installed.
    const { home, env } = makeStopHome("exit 1");
    try {
      const output = NodeChildProcess.execFileSync("sh", ["-s"], {
        input: stopScript,
        env,
        encoding: "utf8",
      });
      assert.deepStrictEqual(JSON.parse(output.trim()), { service: "absent", stoppedPids: [] });
    } finally {
      NodeFS.rmSync(home, { recursive: true, force: true });
    }
  });

  it("surfaces a failed disable instead of reporting success", () => {
    const { home, env } = makeStopHome('case "$*" in *" cat "*) exit 0;; *) exit 1;; esac');
    try {
      assert.throws(() =>
        NodeChildProcess.execFileSync("sh", ["-s"], {
          input: stopScript,
          env,
          encoding: "utf8",
          stdio: ["pipe", "pipe", "pipe"],
        }),
      );
    } finally {
      NodeFS.rmSync(home, { recursive: true, force: true });
    }
  });
});
