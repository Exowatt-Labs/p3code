// @effect-diagnostics nodeBuiltinImport:off - electron-builder loads this hook by path, outside Effect.
// Exowatt: signs, notarizes and staples a P3 Developer ID build with exo-macsign
// (exowatt/exo-macsign: rcodesign and a .p12 file, never a keychain). Signed mac builds set
// mac.identity to null, so electron-builder signs nothing itself and this afterSign hook does it
// before the DMG is made. Credentials come from EXO_MACSIGN_* or ~/.config/exowatt-apple-signing;
// any failure fails the build.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

interface MacAfterSignContext {
  readonly appOutDir: string;
  readonly electronPlatformName: string;
  readonly packager: {
    readonly appInfo: { readonly productFilename: string };
    readonly platformSpecificBuildOptions: {
      readonly entitlements?: string | null;
      readonly provisioningProfile?: string | null;
    };
  };
}

const RESOURCES_DIR = NodeURL.fileURLToPath(new URL("../apps/desktop/resources/", import.meta.url));
const VENDORED_EXO_MACSIGN = NodeURL.fileURLToPath(
  new URL("../exowatt/exo-macsign", import.meta.url),
);

// Electron's helper apps take @electron/osx-sign's default entitlements for their process type.
// Every other nested Mach-O (frameworks, .node addons, node-pty, the Phonon and resource-monitor
// helpers, Cursor's tools) gets the hardened runtime and no entitlements: none JITs, and P3's
// Node children run the main executable (ELECTRON_RUN_AS_NODE) under the main entitlements.
export const MAC_HELPER_ENTITLEMENTS = [
  { suffix: "", file: "entitlements.mac.helper.plist" },
  { suffix: " (Renderer)", file: "entitlements.mac.renderer.plist" },
  { suffix: " (GPU)", file: "entitlements.mac.gpu.plist" },
  { suffix: " (Plugin)", file: "entitlements.mac.plugin.plist" },
] as const;

export interface MacSigningPlan {
  readonly sign: ReadonlyArray<string>;
  readonly notarize: ReadonlyArray<string>;
  readonly verify: ReadonlyArray<string>;
}

export function planMacSigning(input: {
  readonly appPath: string;
  readonly productFilename: string;
  readonly mainEntitlements: string;
  readonly resourcesDir?: string;
}): MacSigningPlan {
  const resourcesDir = input.resourcesDir ?? RESOURCES_DIR;
  return {
    sign: [
      "sign",
      input.appPath,
      "--entitlements",
      input.mainEntitlements,
      ...MAC_HELPER_ENTITLEMENTS.flatMap(({ suffix, file }) => [
        "--entitlements-for",
        `Contents/Frameworks/${input.productFilename} Helper${suffix}.app=${NodePath.join(resourcesDir, file)}`,
      ]),
    ],
    notarize: ["notarize", input.appPath, "--staple"],
    verify: ["verify", input.appPath, "--notarized"],
  };
}

export function resolveExoMacsign(env: NodeJS.ProcessEnv): string {
  return env.EXO_MACSIGN?.trim() || VENDORED_EXO_MACSIGN;
}

function run(exoMacsign: string, args: ReadonlyArray<string>): void {
  const result = NodeChildProcess.spawnSync(exoMacsign, [...args], { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`exo-macsign ${args[0]} failed (exit ${result.status ?? result.signal})`);
  }
}

export default async function afterSign(context: MacAfterSignContext): Promise<void> {
  if (context.electronPlatformName !== "darwin") return;
  const { productFilename } = context.packager.appInfo;
  const options = context.packager.platformSpecificBuildOptions;
  const appPath = NodePath.join(context.appOutDir, `${productFilename}.app`);
  if (!options.entitlements) {
    throw new Error("Signed macOS builds need mac.entitlements for exo-macsign.");
  }
  if (options.provisioningProfile) {
    // What @electron/osx-sign did: the profile that grants the passkey entitlements ships inside.
    NodeFS.copyFileSync(
      options.provisioningProfile,
      NodePath.join(appPath, "Contents/embedded.provisionprofile"),
    );
  }
  const exoMacsign = resolveExoMacsign(process.env);
  const plan = planMacSigning({
    appPath,
    productFilename,
    mainEntitlements: options.entitlements,
  });
  run(exoMacsign, plan.sign);
  run(exoMacsign, plan.notarize);
  run(exoMacsign, plan.verify);
}
