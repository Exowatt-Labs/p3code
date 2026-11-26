// @effect-diagnostics nodeBuiltinImport:off - reads the repository's entitlement plists directly.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import afterSign, {
  MAC_HELPER_ENTITLEMENTS,
  planMacSigning,
  resolveExoMacsign,
} from "./exowatt-mac-after-sign.ts";

const RESOURCES_DIR = NodePath.join(import.meta.dirname, "../apps/desktop/resources");
const entitlementKeys = (file: string) =>
  [
    ...NodeFS.readFileSync(NodePath.join(RESOURCES_DIR, file), "utf8").matchAll(
      /<key>([^<]+)<\/key>\s*<true\/>/gu,
    ),
  ].map((match) => match[1]);

describe("exowatt-mac-after-sign", () => {
  it("signs each Electron helper with its own entitlements, then notarizes, staples and verifies", () => {
    const plan = planMacSigning({
      appPath: "/out/mac-arm64/P3 Code.app",
      productFilename: "P3 Code",
      mainEntitlements: "/repo/apps/desktop/resources/entitlements.mac.plist",
      resourcesDir: "/repo/apps/desktop/resources",
    });
    expect(plan.sign).toEqual([
      "sign",
      "/out/mac-arm64/P3 Code.app",
      "--entitlements",
      "/repo/apps/desktop/resources/entitlements.mac.plist",
      "--entitlements-for",
      "Contents/Frameworks/P3 Code Helper.app=/repo/apps/desktop/resources/entitlements.mac.helper.plist",
      "--entitlements-for",
      "Contents/Frameworks/P3 Code Helper (Renderer).app=/repo/apps/desktop/resources/entitlements.mac.renderer.plist",
      "--entitlements-for",
      "Contents/Frameworks/P3 Code Helper (GPU).app=/repo/apps/desktop/resources/entitlements.mac.gpu.plist",
      "--entitlements-for",
      "Contents/Frameworks/P3 Code Helper (Plugin).app=/repo/apps/desktop/resources/entitlements.mac.plugin.plist",
    ]);
    expect(plan.notarize).toEqual(["notarize", "/out/mac-arm64/P3 Code.app", "--staple"]);
    expect(plan.verify).toEqual(["verify", "/out/mac-arm64/P3 Code.app", "--notarized"]);
  });

  it("gives the helpers @electron/osx-sign's per-process entitlements", () => {
    const jit = "com.apple.security.cs.allow-jit";
    const byFile = Object.fromEntries(
      MAC_HELPER_ENTITLEMENTS.map(({ file }) => [file, entitlementKeys(file)]),
    );
    expect(byFile).toEqual({
      "entitlements.mac.helper.plist": [
        jit,
        "com.apple.security.device.audio-input",
        "com.apple.security.device.camera",
      ],
      "entitlements.mac.renderer.plist": [jit],
      "entitlements.mac.gpu.plist": [jit],
      "entitlements.mac.plugin.plist": [
        jit,
        "com.apple.security.cs.allow-unsigned-executable-memory",
        "com.apple.security.cs.disable-library-validation",
      ],
    });
  });

  it("uses the vendored exo-macsign unless EXO_MACSIGN points elsewhere", () => {
    const vendored = resolveExoMacsign({});
    expect(vendored).toMatch(/[\\/]exowatt[\\/]exo-macsign$/u);
    expect(NodeFS.statSync(vendored).mode & 0o111).not.toBe(0);
    expect(resolveExoMacsign({ EXO_MACSIGN: " /opt/exo-macsign " })).toBe("/opt/exo-macsign");
  });

  it("ignores non-macOS packs and refuses a signed build without entitlements", async () => {
    const context = (electronPlatformName: string) => ({
      appOutDir: "/nonexistent",
      electronPlatformName,
      packager: {
        appInfo: { productFilename: "P3 Code" },
        platformSpecificBuildOptions: {},
      },
    });
    await expect(afterSign(context("linux"))).resolves.toBeUndefined();
    await expect(afterSign(context("darwin"))).rejects.toThrow(/mac\.entitlements/u);
  });
});
