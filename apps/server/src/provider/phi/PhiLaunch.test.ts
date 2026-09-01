import { describe, expect, it } from "vite-plus/test";

import { buildPhiRpcLaunch, resolvePhiLaunchArgs } from "./PhiLaunch.ts";

describe("Phi launch policy", () => {
  it("uses Phi and preserves native customization discovery by default", () => {
    const environment = { PATH: "/test/bin", PHI_TEST: "yes" };
    const launch = buildPhiRpcLaunch({
      launchArgs: [],
      environment,
    });

    expect(launch).toEqual({
      command: "phi",
      args: ["--mode", "rpc"],
      env: environment,
    });
    expect(launch.args.some((arg) => arg.startsWith("--no-"))).toBe(false);
    expect(launch.env).not.toBe(environment);
  });

  it("uses no-session only for explicit ephemeral discovery", () => {
    expect(
      buildPhiRpcLaunch({
        launchArgs: [],
        environment: {},
        ephemeral: true,
      }).args,
    ).toEqual(["--mode", "rpc", "--no-session"]);
  });

  it("loads the P3 runtime extension after user-owned launch arguments", () => {
    expect(
      buildPhiRpcLaunch({
        launchArgs: ["--thinking", "high"],
        environment: {},
        runtimeExtensionPath: "/tmp/p3-phi-runtime.ts",
      }).args,
    ).toEqual(["--mode", "rpc", "--thinking", "high", "--extension", "/tmp/p3-phi-runtime.ts"]);
  });

  it("keeps model, thinking, extension, and package-owned flags", () => {
    expect(
      resolvePhiLaunchArgs(
        '--model anthropic/claude-sonnet --thinking high --extension "./my extension.ts" --offline',
      ),
    ).toEqual({
      ok: true,
      args: [
        "--model",
        "anthropic/claude-sonnet",
        "--thinking",
        "high",
        "--extension",
        "./my extension.ts",
        "--offline",
      ],
    });
  });

  it.each([
    "--mode print",
    "--session /tmp/session.jsonl",
    "--session-dir /tmp/other-store",
    "--resume",
    "--no-session",
    "--approve",
    "--no-approve",
  ])("rejects P3-owned execution and session argument %s", (launchArgs) => {
    const result = resolvePhiLaunchArgs(launchArgs);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain("controlled by P3 Code");
    }
  });

  it("rejects positional prompts while allowing extension equals flags", () => {
    expect(resolvePhiLaunchArgs("hello")).toEqual({
      ok: false,
      message: "Phi launch arguments cannot include positional prompt 'hello'.",
    });
    expect(resolvePhiLaunchArgs("--my-extension-setting=value")).toEqual({
      ok: true,
      args: ["--my-extension-setting=value"],
    });
  });
});
