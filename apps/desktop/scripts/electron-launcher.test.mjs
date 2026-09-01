import { assert, describe, it } from "vite-plus/test";

import {
  APP_BUNDLE_ID,
  makeDevelopmentLauncherScript,
  resolveElectronBinaryPath,
  resolveMacLauncherIconPaths,
  resolveMacLauncherPaths,
} from "./electron-launcher.mjs";

describe("electron development launcher", () => {
  it("uses the dedicated P3 identity for production launches", () => {
    assert.equal(APP_BUNDLE_ID, "com.exowatt.p3code");
  });

  it("uses captured values only as fallbacks for a live runner environment", () => {
    const script = makeDevelopmentLauncherScript({
      electronBinaryPath: "/repo/node_modules/electron/Electron",
      mainEntryPath: "/repo/apps/desktop/dist-electron/main.cjs",
      desktopRoot: "/repo/apps/desktop",
      environment: {
        VITE_DEV_SERVER_URL: "http://127.0.0.1:8526",
        T3CODE_PORT: "16566",
        T3CODE_HOME: "/tmp/t3",
      },
    });

    assert.include(
      script,
      "if [ -z \"${VITE_DEV_SERVER_URL:-}\" ]; then export VITE_DEV_SERVER_URL='http://127.0.0.1:8526'; fi",
    );
    assert.notInclude(script, "\nexport VITE_DEV_SERVER_URL=");
    assert.include(
      script,
      "exec '/repo/node_modules/electron/Electron' --t3code-dev-root='/repo/apps/desktop' '/repo/apps/desktop/dist-electron/main.cjs' \"$@\"",
    );
  });

  it("carries the exowatt dev-launcher settings into Dock relaunches", () => {
    const script = makeDevelopmentLauncherScript({
      electronBinaryPath: "/repo/node_modules/electron/Electron",
      mainEntryPath: "/repo/apps/desktop/dist-electron/main.cjs",
      desktopRoot: "/repo/apps/desktop",
      environment: {
        T3CODE_DEV_INSTANCE: "p3code-dev",
        T3CODE_DESKTOP_KEYCHAIN_APP_NAME: "t3code",
      },
    });

    assert.include(
      script,
      "if [ -z \"${T3CODE_DEV_INSTANCE:-}\" ]; then export T3CODE_DEV_INSTANCE='p3code-dev'; fi",
    );
    assert.include(
      script,
      "if [ -z \"${T3CODE_DESKTOP_KEYCHAIN_APP_NAME:-}\" ]; then export T3CODE_DESKTOP_KEYCHAIN_APP_NAME='t3code'; fi",
    );
    assert.notInclude(
      makeDevelopmentLauncherScript({
        electronBinaryPath: "/repo/node_modules/electron/Electron",
        mainEntryPath: "/repo/apps/desktop/dist-electron/main.cjs",
        desktopRoot: "/repo/apps/desktop",
        environment: {},
      }),
      "T3CODE_DESKTOP_KEYCHAIN_APP_NAME",
    );
  });

  it("hands Dock/Spotlight starts to the P3 Code Dev launcher app when one is known", () => {
    const base = {
      electronBinaryPath: "/repo/node_modules/electron/Electron",
      mainEntryPath: "/repo/apps/desktop/dist-electron/main.cjs",
      desktopRoot: "/repo/apps/desktop",
    };
    const script = makeDevelopmentLauncherScript({
      ...base,
      environment: {
        VITE_DEV_SERVER_URL: "http://127.0.0.1:5733",
        T3CODE_DEV_RELAUNCH_APP: "/Applications/P3 Code Dev.app",
      },
    });
    const lines = script.split("\n");

    // The hand-off is keyed on the dev-runner environment being absent, so it
    // must run before the baked VITE_DEV_SERVER_URL fallback is exported.
    const shimIndex = lines.findIndex((line) => line.includes("/usr/bin/open -a"));
    const fallbackIndex = lines.findIndex((line) => line.includes("export VITE_DEV_SERVER_URL="));
    assert.isAbove(shimIndex, 0);
    assert.isBelow(shimIndex, fallbackIndex);
    assert.equal(
      lines[shimIndex],
      "if [ -z \"${VITE_DEV_SERVER_URL:-}\" ] && [ -d '/Applications/P3 Code Dev.app' ]; then exec /usr/bin/open -a '/Applications/P3 Code Dev.app'; fi",
    );

    assert.notInclude(makeDevelopmentLauncherScript({ ...base, environment: {} }), "/usr/bin/open");
    assert.notInclude(
      makeDevelopmentLauncherScript({
        ...base,
        environment: { T3CODE_DEV_RELAUNCH_APP: "/not/an/app/bundle" },
      }),
      "/usr/bin/open",
    );
  });

  it("repairs Electron before loading the package entrypoint", () => {
    const calls = [];
    const electronPath = resolveElectronBinaryPath({
      ensureRuntime: () => {
        calls.push("ensure");
      },
      createRequire: () => (specifier) => {
        calls.push(`require:${specifier}`);
        return "/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron";
      },
      moduleUrl: import.meta.url,
    });

    assert.equal(
      electronPath,
      "/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
    );
    assert.deepEqual(calls, ["ensure", "require:electron"]);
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
      environment: {},
    });
    assert.include(
      script,
      "exec '/repo/apps/desktop/.electron-runtime/P3 Code (Dev).app/Contents/MacOS/Electron'",
    );
    assert.notInclude(script, "node_modules/electron");
  });

  it("derives launcher icons from canonical development and production assets", () => {
    const development = resolveMacLauncherIconPaths("/runtime", true);
    const production = resolveMacLauncherIconPaths("/runtime", false);

    // The source icons are real repo paths, joined for the host.
    assert.match(development.sourceIconPath, /assets[\\/]dev[\\/]blueprint-macos-1024\.png$/);
    assert.equal(development.generatedIconPath, "/runtime/icon-dev.icns");
    assert.match(production.sourceIconPath, /assets[\\/]prod[\\/]black-macos-1024\.png$/);
    assert.equal(production.generatedIconPath, "/runtime/icon-prod.icns");
  });
});
