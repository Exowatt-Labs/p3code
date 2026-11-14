// @effect-diagnostics nodeBuiltinImport:off globalFetch:off -- The plain-TypeScript downloader streams and hashes ~330 MB with a fetch it can fake in tests; the cache path is under the home folder.
// Exowatt: SpeechModelStore with the phonon-coreml engine's model folder beside
// upstream's GGUF files. Phonon-2 requests go to PhononModelPreparation; every
// other model (and Silero) is upstream's store, unchanged.
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import * as ServerConfig from "../../../config.ts";
import * as SpeechModelStore from "../../SpeechModelStore.ts";
import {
  PHONON_HELPER_EXECUTABLE,
  PHONON_SPEECH_MODEL_ID,
  PhononHostReference,
  startPhononHelper,
} from "./catalog.ts";
import { PhononModelDownloader } from "./PhononModelDownloader.ts";
import { PhononModelPreparation } from "./PhononModelPreparation.ts";
import {
  PHONON_MODEL_FILES,
  PHONON_MODEL_PACKAGE,
  PHONON_MODEL_REVISION,
  phononModelFileUrl,
} from "./phononModelFiles.ts";

const failure = (method: string, cause: unknown) =>
  PlatformError.systemError({
    _tag: "Unknown",
    module: "PhononModelStore",
    method,
    description: cause instanceof Error ? cause.message : String(cause),
    cause,
  });

const makePhononModelPreparation = (input: {
  readonly stateDir: string;
  readonly helperPath: string | null;
}) =>
  new PhononModelPreparation({
    downloader: new PhononModelDownloader({
      rootDir: NodePath.join(input.stateDir, "speech", "models", "phonon-2"),
      revision: PHONON_MODEL_REVISION,
      files: PHONON_MODEL_FILES,
      fileUrl: (file) => phononModelFileUrl(file),
      fetch: async (url, init) => {
        const response = await fetch(url, { headers: init.headers, signal: init.signal });
        return {
          status: response.status,
          ok: response.ok,
          body: response.body as AsyncIterable<Uint8Array> | null,
        };
      },
    }),
    sourcePackage: PHONON_MODEL_PACKAGE,
    helperCacheDir: NodePath.join(NodeOS.homedir(), "Library", "Caches", PHONON_HELPER_EXECUTABLE),
    startHelper: (modelDir) => {
      if (!input.helperPath) throw new Error("This server cannot run the Phonon-2 helper.");
      return startPhononHelper(input.helperPath)(modelDir);
    },
  });

export const layer = Layer.effect(
  SpeechModelStore.SpeechModelStore,
  Effect.gen(function* () {
    const upstream = yield* SpeechModelStore.SpeechModelStore;
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const host = yield* PhononHostReference;
    const phonon = makePhononModelPreparation({
      stateDir: path.resolve(config.stateDir),
      helperPath: host.helperPath,
    });
    const isPhonon = (model: { readonly id: string }) => model.id === PHONON_SPEECH_MODEL_ID;
    const isPrepared = Effect.promise(() => phonon.isPrepared().catch(() => false));

    return SpeechModelStore.SpeechModelStore.of({
      isReady: Effect.fn("PhononModelStore.isReady")(function* (model) {
        return isPhonon(model) ? yield* isPrepared : yield* upstream.isReady(model);
      }),
      installedPath: Effect.fn("PhononModelStore.installedPath")(function* (model) {
        if (!isPhonon(model)) return yield* upstream.installedPath(model);
        return (yield* isPrepared) ? phonon.modelDir : undefined;
      }),
      // Phonon-2 is a pinned folder this store prepares itself; nothing to link.
      link: Effect.fn("PhononModelStore.link")(function* (models, source) {
        return yield* upstream.link(
          models.filter((model) => !isPhonon(model)),
          source,
        );
      }),
      linkedFrom: Effect.fn("PhononModelStore.linkedFrom")(function* (model) {
        return isPhonon(model) ? undefined : yield* upstream.linkedFrom(model);
      }),
      download: Effect.fn("PhononModelStore.download")(function* (model, progress) {
        if (!isPhonon(model)) return yield* upstream.download(model, progress);
        return yield* Effect.tryPromise({
          try: (signal) => phonon.download(signal, progress),
          catch: (cause) => failure("download", cause),
        });
      }),
      remove: Effect.fn("PhononModelStore.remove")(function* (model) {
        if (!isPhonon(model)) return yield* upstream.remove(model);
        yield* Effect.tryPromise({
          try: () => phonon.remove(),
          catch: (cause) => failure("remove", cause),
        });
      }),
    });
  }),
).pipe(Layer.provide(SpeechModelStore.layer));
