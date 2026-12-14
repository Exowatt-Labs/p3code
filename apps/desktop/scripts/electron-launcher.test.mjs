import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeOS from "node:os";

import { assert, describe, it } from "vite-plus/test";

import { devAppPattern } from "./dev-app-cleanup.ts";
import {
  APP_BUNDLE_ID,
  makeDevelopmentEnvironmentScript,
  makeDevelopmentLauncherScript,
  resolveMacLauncherPaths,
} from "./electron-launcher.mjs";

describe("electron development launcher (exowatt)", () => {
  it("uses the dedicated P3 identity for production launches", () => {
    assert.equal(APP_BUNDLE_ID, "com.exowatt.p3code");
  });

  it("carries the exowatt dev-launcher settings into Dock relaunches", () => {
    const script = makeDevelopmentEnvironmentScript({
      T3CODE_DEV_INSTANCE: "p3code-dev",
      T3CODE_DESKTOP_KEYCHAIN_APP_NAME: "t3code",
    });

    assert.include(
      script,
      "if [ -z \"${T3CODE_DEV_INSTANCE:-}\" ]; then export T3CODE_DEV_INSTANCE='p3code-dev'; fi",
    );
    assert.include(
      script,
      "if [ -z \"${T3CODE_DESKTOP_KEYCHAIN_APP_NAME:-}\" ]; then export T3CODE_DESKTOP_KEYCHAIN_APP_NAME='t3code'; fi",
    );
    assert.notInclude(makeDevelopmentEnvironmentScript({}), "T3CODE_DESKTOP_KEYCHAIN_APP_NAME");
  });

  it("hands Dock/Spotlight starts to the P3 Code Dev launcher app when one is known", () => {
    const script = makeDevelopmentEnvironmentScript({
      VITE_DEV_SERVER_URL: "http://127.0.0.1:5733",
      T3CODE_DEV_RELAUNCH_APP: "/Applications/P3 Code Dev.app",
    });
    const lines = script.split("\n");

    // The hand-off is keyed on the dev-runner environment being absent, so it
    // must run before the baked VITE_DEV_SERVER_URL fallback is exported.
    const shimIndex = lines.findIndex((line) => line.includes("/usr/bin/open -a"));
    const fallbackIndex = lines.findIndex((line) => line.includes("export VITE_DEV_SERVER_URL="));
    assert.equal(shimIndex, 0);
    assert.isBelow(shimIndex, fallbackIndex);
    assert.equal(
      lines[shimIndex],
      "if [ -z \"${VITE_DEV_SERVER_URL:-}\" ] && [ -d '/Applications/P3 Code Dev.app' ]; then exec /usr/bin/open -a '/Applications/P3 Code Dev.app'; fi",
    );

    assert.notInclude(makeDevelopmentEnvironmentScript({}), "/usr/bin/open");
    assert.notInclude(
      makeDevelopmentEnvironmentScript({ T3CODE_DEV_RELAUNCH_APP: "/not/an/app/bundle" }),
      "/usr/bin/open",
    );
  });

  it("keeps the native Electron executable name inside the branded macOS bundle", () => {
    const paths = resolveMacLauncherPaths(
      "/repo/apps/desktop/.electron-runtime/P3 Code (Dev).app",
      "P3 Code (Dev)",
    );

    assert.equal(paths.launcherExecutableName, "P3 Code (Dev) Launcher");
    assert.equal(
      paths.launcherBinaryPath,
      "/repo/apps/desktop/.electron-runtime/P3 Code (Dev).app/Contents/MacOS/P3 Code (Dev) Launcher",
    );
    assert.equal(
      paths.runtimeElectronBinaryPath,
      "/repo/apps/desktop/.electron-runtime/P3 Code (Dev).app/Contents/MacOS/Electron",
    );

    const script = makeDevelopmentLauncherScript({
      electronBinaryPath: paths.runtimeElectronBinaryPath,
      mainEntryPath: "/repo/apps/desktop/dist-electron/main.cjs",
      desktopRoot: "/repo/apps/desktop",
      environmentFilePath: "/repo/apps/desktop/.electron-runtime/dev-environment.sh",
    });
    assert.include(
      script,
      "exec '/repo/apps/desktop/.electron-runtime/P3 Code (Dev).app/Contents/MacOS/Electron'",
    );
    assert.notInclude(script, "node_modules/electron");
  });
});

it
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Native pgrep is unavailable on Windows.
  .skipIf(NodeOS.platform() === "win32")
  .each([
    "/tmp/t3-feature.one/apps/desktop",
    "/tmp/t3-feature.one [two](three)+?^${four}|back\\slash*/apps/desktop",
  ])("dev cleanup matches only the literal root argument: %s", async (desktopDir) => {
  const pattern = devAppPattern(desktopDir);
  const flag = `--t3code-dev-root=${desktopDir}`;
  const argvCases = [
    [flag],
    [flag, "main.cjs"],
    [flag.replace(".one", "Xone")],
    [`${flag}-two`],
    [`prefix${flag}`],
    [`--t3code-dev-root=/other${desktopDir}`],
  ];
  const children = [];
  try {
    for (const args of argvCases) {
      const child = NodeChildProcess.spawn(
        process.execPath,
        ["-e", "process.send('ready'); setInterval(() => {}, 1000)", "--", ...args],
        { stdio: ["ignore", "ignore", "inherit", "ipc"] },
      );
      children.push(child);
      await Promise.race([
        NodeEvents.once(child, "message"),
        NodeEvents.once(child, "exit").then(() => {
          throw new Error("Fixture exited before readiness");
        }),
      ]);
    }
    // Use the native ERE engine, but never execute the launcher's signal-producing command.
    const result = NodeChildProcess.spawnSync(
      "pgrep",
      ["-P", String(process.pid), "-f", "--", pattern],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    const matches = result.stdout.trim().split(/\s+/).map(Number);
    assert.sameMembers(
      matches,
      children.slice(0, 2).map((child) => child.pid),
    );
  } finally {
    await Promise.all(
      children.map(async (child) => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = NodeEvents.once(child, "exit");
        child.kill("SIGTERM");
        await exited;
      }),
    );
  }
});
