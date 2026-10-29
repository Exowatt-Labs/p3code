// @effect-diagnostics nodeBuiltinImport:off -- Resolves the bundled helper path and Darwin release at the native adapter boundary.
// Exowatt: Effect service around PhononDictation for the desktop IPC surface.
import type { ExowattPhononStatus, ExowattPhononTranscription } from "@t3tools/contracts";
import * as Electron from "electron";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { PhononDictation, resolvePhononAvailability } from "./PhononDictation.ts";
import { PhononHelperProcess } from "./PhononHelperProcess.ts";
import { type PhononFetch, PhononModelDownloader } from "./PhononModelDownloader.ts";
import {
  PHONON_MODEL_FILES,
  PHONON_MODEL_PACKAGE,
  PHONON_MODEL_REVISION,
  phononModelFileUrl,
} from "./phononModelFiles.ts";

const PHONON_HELPER_EXECUTABLE = "p3-phonon-helper";

/**
 * Per `userData` profile, so two profiles (e.g. Dev alongside production,
 * both explicitly supported per `exowatt/README.md`) never share a temp dir
 * one can wipe out from under the other's in-flight PCM file.
 */
export function resolvePhononTempDir(userDataPath: string): string {
  return NodePath.join(userDataPath, "phonon-tmp");
}

export class DesktopPhononTranscribeError extends Schema.TaggedError<DesktopPhononTranscribeError>()(
  "DesktopPhononTranscribeError",
  { message: Schema.String },
) {}

export class DesktopPhonon extends Context.Service<
  DesktopPhonon,
  {
    readonly isAvailable: Effect.Effect<boolean>;
    readonly getStatus: Effect.Effect<ExowattPhononStatus>;
    readonly download: Effect.Effect<ExowattPhononStatus>;
    readonly cancelDownload: Effect.Effect<ExowattPhononStatus>;
    readonly deleteModel: Effect.Effect<ExowattPhononStatus>;
    readonly transcribe: (
      pcm: Uint8Array,
    ) => Effect.Effect<ExowattPhononTranscription, DesktopPhononTranscribeError>;
  }
>()("@t3tools/desktop/phonon/DesktopPhonon") {}

const electronFetch: PhononFetch = async (url, init) => {
  const response = await Electron.net.fetch(url, { headers: init.headers, signal: init.signal });
  return {
    status: response.status,
    ok: response.ok,
    body: response.body as AsyncIterable<Uint8Array> | null,
  };
};

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const { path } = environment;
  const helperCandidates = environment.isPackaged
    ? [path.join(environment.resourcesPath, "phonon-helper", PHONON_HELPER_EXECUTABLE)]
    : [
        path.join(
          environment.rootDir,
          "native/phonon-helper/.build/release",
          PHONON_HELPER_EXECUTABLE,
        ),
      ];
  const helperPath = helperCandidates.find((candidate) => NodeFS.existsSync(candidate)) ?? null;
  const availability = resolvePhononAvailability({
    platform: environment.platform,
    arch: environment.processArch,
    darwinRelease: NodeOS.release(),
    helperPath,
  });

  // Built on first use: Electron's userData path is settled by then.
  let dictation: PhononDictation | undefined;
  const get = () => {
    dictation ??= new PhononDictation({
      availability,
      tempDir: resolvePhononTempDir(Electron.app.getPath("userData")),
      sourcePackage: PHONON_MODEL_PACKAGE,
      helperCacheDir: path.join(NodeOS.homedir(), "Library", "Caches", PHONON_HELPER_EXECUTABLE),
      downloader: new PhononModelDownloader({
        rootDir: path.join(Electron.app.getPath("userData"), "models", "phonon-2"),
        revision: PHONON_MODEL_REVISION,
        files: PHONON_MODEL_FILES,
        fileUrl: (file) => phononModelFileUrl(file),
        fetch: electronFetch,
      }),
      startHelper: (modelDir) => new PhononHelperProcess({ helperPath: helperPath!, modelDir }),
    });
    return dictation;
  };
  yield* Effect.addFinalizer(() => Effect.sync(() => dictation?.dispose()));

  const status = (run: (d: PhononDictation) => Promise<ExowattPhononStatus>) =>
    Effect.promise(() =>
      run(get()).catch((error: unknown): ExowattPhononStatus => ({
        state: "error",
        message: error instanceof Error ? error.message : String(error),
      })),
    );

  return DesktopPhonon.of({
    isAvailable: Effect.sync(() => availability.available),
    getStatus: status((d) => d.getStatus()),
    download: status((d) => d.download()),
    cancelDownload: status((d) => d.cancelDownload()),
    deleteModel: status((d) => d.deleteModel()),
    transcribe: Effect.fn("DesktopPhonon.transcribe")(function* (pcm: Uint8Array) {
      return yield* Effect.tryPromise({
        try: () => get().transcribe(pcm),
        catch: (error) =>
          new DesktopPhononTranscribeError({
            message: error instanceof Error ? error.message : String(error),
          }),
      });
    }),
  });
});

export const layer = Layer.effect(DesktopPhonon, make);
