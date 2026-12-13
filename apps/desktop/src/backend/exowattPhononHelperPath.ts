// oxlint-disable effecttsgo/node-builtin-import -- Probes for the bundled helper binary before the backend spawns.
// Exowatt: tells the local environment server where the Phonon-2 helper is, so its
// speech catalog can offer the phonon-coreml engine (apps/server/src/speech/exowatt/phonon).
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const PHONON_HELPER_PATH_ENV = "P3_PHONON_HELPER_PATH";
const PHONON_HELPER_EXECUTABLE = "p3-phonon-helper";

export function resolveDesktopPhononHelperPath(
  environment: {
    readonly platform: NodeJS.Platform;
    readonly processArch: string;
    readonly isPackaged: boolean;
    readonly resourcesPath: string;
    readonly rootDir: string;
  },
  exists: (path: string) => boolean = NodeFS.existsSync,
): string | undefined {
  if (environment.platform !== "darwin" || environment.processArch !== "arm64") return undefined;
  const candidate = environment.isPackaged
    ? NodePath.join(environment.resourcesPath, "phonon-helper", PHONON_HELPER_EXECUTABLE)
    : // Dev: `swift build -c release --arch arm64` in native/phonon-helper.
      NodePath.join(
        environment.rootDir,
        "native/phonon-helper/.build/release",
        PHONON_HELPER_EXECUTABLE,
      );
  return exists(candidate) ? candidate : undefined;
}
