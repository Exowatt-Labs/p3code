// @effect-diagnostics nodeBuiltinImport:off - boots the packed CLI as a real child process.
// @effect-diagnostics globalDate:off - Date.now only bounds the readiness poll.
// @effect-diagnostics globalFetch:off - plain fetch probes the child from outside any Effect runtime.
// @effect-diagnostics globalTimers:off - plain timers pace the poll and the kill grace period.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, it } from "@effect/vitest";

/**
 * Exowatt: the shipped artifact is the packed `dist/bin.mjs`, not `src/bin.ts`.
 * Third-party packages bundle differently from how plain Node loads them (the
 * jsonc-parser UMD entry survived bundling as a runtime `require("./impl/*")`
 * and crash-looped every packed server), and no other test exercises that
 * bundle. Pack into a scratch directory, boot it the way the desktop app and the
 * remote installer do, and require it to answer HTTP.
 */

const serverRoot = NodePath.resolve(import.meta.dirname, "..");
const vpBin = NodePath.join(serverRoot, "node_modules", ".bin", "vp");
const READY_TIMEOUT_MS = 45_000;

function run(command: string, args: ReadonlyArray<string>, cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    NodeChildProcess.execFile(
      command,
      args,
      { cwd, env: process.env, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(
            new Error(
              `${command} ${args.join(" ")} failed: ${error.message}\n${stdout}\n${stderr}`,
            ),
          );
          return;
        }
        resolve(`${stdout}${stderr}`);
      },
    );
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = NodeNet.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === "object") {
          resolve(address.port);
        } else {
          reject(new Error("could not reserve a port"));
        }
      });
    });
  });
}

async function answersHttp(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/`, {
      signal: AbortSignal.timeout(1_000),
      redirect: "manual",
    });
    return response.status > 0;
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

it("packed server bundle boots under the running Node and serves HTTP", async () => {
  const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "p3-server-bundle-"));
  const outDir = NodePath.join(scratch, "dist");
  const baseDir = NodePath.join(scratch, "state");
  NodeFS.mkdirSync(baseDir, { recursive: true });
  // The bundle keeps native packages external (scripts/lib/cli-external-packages.ts)
  // and resolves them from the nearest node_modules, exactly like the packaged app.
  NodeFS.symlinkSync(
    NodePath.join(serverRoot, "node_modules"),
    NodePath.join(scratch, "node_modules"),
    "junction",
  );
  let child: NodeChildProcess.ChildProcess | undefined;
  let output = "";
  try {
    await run(vpBin, ["pack", "--out-dir", outDir], serverRoot);
    const entry = NodePath.join(outDir, "bin.mjs");
    assert.isTrue(NodeFS.existsSync(entry), `pack produced no ${entry}`);

    const port = await freePort();
    child = NodeChildProcess.spawn(
      process.execPath,
      [
        entry,
        "serve",
        "--mode",
        "desktop",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--base-dir",
        baseDir,
        "--no-browser",
      ],
      {
        cwd: serverRoot,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    const process_ = child;
    const hasExited = () => process_.exitCode !== null || process_.signalCode !== null;

    const deadline = Date.now() + READY_TIMEOUT_MS;
    let ready = false;
    while (!ready && Date.now() < deadline && !hasExited()) {
      ready = await answersHttp(port);
      if (!ready) {
        await sleep(250);
      }
    }
    assert.isTrue(
      ready,
      hasExited()
        ? `server exited before listening (code=${process_.exitCode} signal=${process_.signalCode}):\n${output}`
        : `server did not answer on 127.0.0.1:${port} within ${READY_TIMEOUT_MS}ms:\n${output}`,
    );
  } finally {
    if (child && child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child?.kill("SIGKILL");
          resolve();
        }, 5_000);
        child?.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    NodeFS.rmSync(scratch, { recursive: true, force: true });
  }
}, 120_000);
