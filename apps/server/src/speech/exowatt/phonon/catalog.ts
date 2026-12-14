// @effect-diagnostics nodeBuiltinImport:off -- Resolves the helper binary and the Darwin release at the engine boundary.
// Exowatt: the phonon-coreml engine in upstream's environment speech catalog.
// Phonon-2 is listed only on darwin-arm64 hosts (macOS 15+) whose server can
// resolve the p3-phonon-helper binary; there it is the recommended English model
// and the default. Every other host sees upstream's catalog unchanged.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import { PHONON_SPEECH_MODEL_ID } from "@t3tools/shared/exowatt";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import {
  DEFAULT_SPEECH_MODEL_ID as UPSTREAM_DEFAULT_SPEECH_MODEL_ID,
  SPEECH_MODELS as UPSTREAM_SPEECH_MODELS,
  type SpeechModel,
} from "../../model.ts";
import { loadNativeSpeechModel } from "../../native.ts";
import { loadPhononSpeechModel, type LoadedSpeechModel } from "./phononEngine.ts";
import { markPhononSpeechModel } from "./phononVocabulary.ts";
import { PhononHelperProcess } from "./PhononHelperProcess.ts";
import { PHONON_MODEL_FILES, PHONON_MODEL_REVISION } from "./phononModelFiles.ts";

export { PHONON_SPEECH_MODEL_ID };
/** Set by the desktop backend when it spawns the server (see DesktopBackendConfiguration). */
const PHONON_HELPER_PATH_ENV = "P3_PHONON_HELPER_PATH";
export const PHONON_HELPER_EXECUTABLE = "p3-phonon-helper";

const PHONON_SPEECH_MODEL: SpeechModel = {
  id: PHONON_SPEECH_MODEL_ID,
  revision: PHONON_MODEL_REVISION,
  name: "Phonon-2",
  description: "Apple Neural Engine · English · ~330 MB · fastest on Apple silicon",
  // A folder, not one GGUF file; PhononModelStore owns it and pins each file's SHA-256.
  filename: "phonon-2",
  size: PHONON_MODEL_FILES.reduce((total, file) => total + file.sizeBytes, 0),
  sha256: "",
  languages: ["en"],
  accuracy: 0,
  speed: 0,
  // Handy's benchmark, which scores every other row, has not run Phonon-2. Its 5.21% WER is the
  // Open ASR Leaderboard mean, a different test set, so no score is shown beside Handy's.
  benchmark: { accuracy: {}, secondsPer30s: { accelerated: null } },
  recommended: true,
  supportsStreaming: false,
  supportsLanguageDetection: false,
  supportsTranslation: false,
  engine: "phonon-coreml",
};

export type PhononHost = {
  readonly helperPath: string | null;
  /** `os.release()`: Darwin 24 is macOS 15, the first with Core ML multifunction models. */
  readonly darwinRelease: string;
};

function resolvePhononHost(env: NodeJS.ProcessEnv = process.env): PhononHost {
  const candidate = env[PHONON_HELPER_PATH_ENV]?.trim();
  return {
    helperPath: candidate && NodeFS.existsSync(candidate) ? candidate : null,
    darwinRelease: NodeOS.release(),
  };
}

export const PhononHostReference = Context.Reference<PhononHost>("p3/speech/PhononHost", {
  defaultValue: () => resolvePhononHost(),
});

/** The helper path when this host can run Phonon-2, else null. */
function phononHelperPathFor(input: {
  readonly platform: string;
  readonly architecture: string;
  readonly host: PhononHost;
}): string | null {
  if (input.platform !== "darwin" || input.architecture !== "arm64") return null;
  if (Number.parseInt(input.host.darwinRelease, 10) < 24) return null;
  return input.host.helperPath;
}

export const startPhononHelper = (helperPath: string) => (modelDir: string) =>
  new PhononHelperProcess({ helperPath, modelDir });

/**
 * SpeechService's catalog: upstream's models plus Phonon-2 where it runs, the effective
 * default, and the engine each model loads with.
 */
export const makeExowattSpeechCatalog = Effect.gen(function* () {
  const helperPath = phononHelperPathFor({
    platform: yield* HostProcess.Platform,
    architecture: yield* HostProcess.Architecture,
    host: yield* PhononHostReference,
  });
  const models: readonly SpeechModel[] = helperPath
    ? [
        PHONON_SPEECH_MODEL,
        ...UPSTREAM_SPEECH_MODELS.map((model) =>
          model.id === UPSTREAM_DEFAULT_SPEECH_MODEL_ID ? { ...model, recommended: false } : model,
        ),
      ]
    : UPSTREAM_SPEECH_MODELS;
  const defaultModelId = helperPath ? PHONON_SPEECH_MODEL_ID : UPSTREAM_DEFAULT_SPEECH_MODEL_ID;
  const getSpeechModel = (modelId: string) => models.find((model) => model.id === modelId);

  return {
    models,
    defaultModelId,
    getSpeechModel,
    phononAvailable: helperPath !== null,
    load: (
      definition: SpeechModel,
      modelPath: string,
      signal: AbortSignal,
      acceleration: string,
      vadPath?: string,
    ): Promise<LoadedSpeechModel> =>
      // Phonon-2 has one backend; SpeechService's auto-to-CPU retry restarts its helper instead.
      definition.engine === "phonon-coreml" && helperPath
        ? loadPhononSpeechModel({
            modelDir: modelPath,
            signal,
            startHelper: startPhononHelper(helperPath),
          }).then(markPhononSpeechModel)
        : loadNativeSpeechModel(modelPath, signal, undefined, acceleration, vadPath),
    /**
     * The settings default is upstream's Parakeet id, so it cannot tell "never chosen" from
     * "chose Parakeet". Where Phonon-2 runs, an uninstalled Parakeet default means never chosen
     * and reads as Phonon-2; once Phonon-2 is installed that choice is saved, so installing
     * Parakeet later does not switch models. An installed Parakeet is always respected.
     */
    withEffectiveModel: <Settings extends { readonly speechModelId: string }, E>(
      settings: Settings,
      isReady: (model: SpeechModel) => Effect.Effect<boolean>,
      save: (speechModelId: string) => Effect.Effect<unknown, E>,
    ): Effect.Effect<Settings> => {
      const upstreamDefault = getSpeechModel(UPSTREAM_DEFAULT_SPEECH_MODEL_ID);
      if (!helperPath || !upstreamDefault || settings.speechModelId !== upstreamDefault.id)
        return Effect.succeed(settings);
      return Effect.gen(function* () {
        if (yield* isReady(upstreamDefault)) return settings;
        if (yield* isReady(PHONON_SPEECH_MODEL))
          yield* save(PHONON_SPEECH_MODEL_ID).pipe(Effect.ignore);
        return { ...settings, speechModelId: PHONON_SPEECH_MODEL_ID };
      });
    },
  };
});

export type ExowattSpeechCatalog = Effect.Success<typeof makeExowattSpeechCatalog>;
