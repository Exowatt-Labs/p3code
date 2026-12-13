// exowatt-phonon-guard: fails when an upstream merge drops the Phonon-2 (phonon-coreml)
// speech engine. Recorded in docs/internals/exowatt-delta.md; if this breaks during a
// rebase, re-attach the engine to the speech catalog instead of deleting the test.
import { beforeEach, expect, vi } from "vite-plus/test";
import { it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS } from "@t3tools/contracts";

import * as ServerSettings from "../../../serverSettings.ts";
import * as SpeechCleanupTagger from "../../cleanup/CleanupTagger.ts";
import { DEFAULT_SPEECH_MODEL_ID } from "../../model.ts";
import * as SpeechModelStore from "../../SpeechModelStore.ts";
import * as SpeechService from "../../SpeechService.ts";
import {
  makeExowattSpeechCatalog,
  PHONON_SPEECH_MODEL_ID,
  PhononHostReference,
} from "./catalog.ts";

const engines = vi.hoisted(() => {
  const loaded = (backend: string) => ({
    backend,
    languages: ["en"],
    supportsStreaming: false,
    supportsLongForm: true,
    supportsTranslation: false,
    supportsVocabulary: false,
    begin: async () => {},
    feed: async () => ({ revision: 1, text: null }),
    finish: async () => `${backend} text`,
    reset: async () => {},
    transcribe: async () => ({ text: `${backend} text` }),
    dispose: async () => {},
  });
  return {
    phonon: vi.fn(async (_input: { modelDir: string }) => loaded("Apple Neural Engine")),
    native: vi.fn(async (_path: string) => loaded("CPU")),
  };
});
vi.mock("./phononEngine.ts", () => ({ loadPhononSpeechModel: engines.phonon }));
vi.mock("../../native.ts", () => ({
  loadNativeSpeechModel: engines.native,
  listNativeSpeechGpuDevices: async () => [],
}));

const ready = new Set<string>();
const store = Layer.succeed(
  SpeechModelStore.SpeechModelStore,
  SpeechModelStore.SpeechModelStore.of({
    isReady: (model) => Effect.sync(() => ready.has(model.id)),
    installedPath: (model) =>
      Effect.sync(() => (ready.has(model.id) ? `/state/${model.id}` : undefined)),
    download: (model) => Effect.succeed(`/state/${model.id}`),
    link: () => Effect.succeed([]),
    linkedFrom: () => Effect.undefined,
    remove: () => Effect.void,
  }),
);
const appleSilicon = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provideService(HostProcess.Platform, "darwin"),
    Effect.provideService(HostProcess.Architecture, "arm64"),
    Effect.provideService(PhononHostReference, {
      helperPath: "/P3 Code.app/Contents/Resources/phonon-helper/p3-phonon-helper",
      darwinRelease: "24.6.0",
    }),
  );
const speechLayer = SpeechService.layer.pipe(
  Layer.provide(store),
  Layer.provide(
    Layer.succeed(SpeechCleanupTagger.SpeechCleanupTagger, {
      clean: () => Effect.undefined,
      release: Effect.void,
    }),
  ),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provide(NodeServices.layer),
);

beforeEach(() => {
  vi.clearAllMocks();
  ready.clear();
});

it.effect("lists Phonon-2 first and as the default only on darwin-arm64 with the helper", () =>
  Effect.gen(function* () {
    const mac = yield* appleSilicon(makeExowattSpeechCatalog);
    expect(mac.models[0]?.id).toBe(PHONON_SPEECH_MODEL_ID);
    expect(mac.getSpeechModel(PHONON_SPEECH_MODEL_ID)?.engine).toBe("phonon-coreml");
    expect(mac.defaultModelId).toBe(PHONON_SPEECH_MODEL_ID);
    expect(mac.getSpeechModel(DEFAULT_SPEECH_MODEL_ID)?.recommended).toBe(false);

    const hosts = [
      { platform: "linux", architecture: "x64", helperPath: "/helper", darwinRelease: "6.8" },
      { platform: "darwin", architecture: "x64", helperPath: "/helper", darwinRelease: "24.0.0" },
      { platform: "darwin", architecture: "arm64", helperPath: null, darwinRelease: "24.0.0" },
      { platform: "darwin", architecture: "arm64", helperPath: "/helper", darwinRelease: "23.6.0" },
    ] as const;
    for (const host of hosts) {
      const catalog = yield* makeExowattSpeechCatalog.pipe(
        Effect.provideService(HostProcess.Platform, host.platform),
        Effect.provideService(HostProcess.Architecture, host.architecture),
        Effect.provideService(PhononHostReference, host),
      );
      expect(catalog.getSpeechModel(PHONON_SPEECH_MODEL_ID)).toBeUndefined();
      expect(catalog.defaultModelId).toBe(DEFAULT_SPEECH_MODEL_ID);
      expect(catalog.getSpeechModel(DEFAULT_SPEECH_MODEL_ID)?.recommended).toBe(true);
    }
  }),
);

it.effect("routes an untouched default to the Phonon engine and saves it once installed", () =>
  appleSilicon(
    Effect.gen(function* () {
      const speech = yield* SpeechService.SpeechService;
      const settings = yield* ServerSettings.ServerSettingsService;
      const status = yield* speech.status;
      expect(status.supported && status.modelId).toBe(PHONON_SPEECH_MODEL_ID);
      expect(status.supported && status.state).toBe("missing-model");

      ready.add(PHONON_SPEECH_MODEL_ID);
      const pcm = new Uint8Array(new Float32Array([0.25]).buffer);
      expect(yield* speech.transcribe(pcm, DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS)).toBe(
        "Apple Neural Engine text",
      );
      expect(engines.phonon).toHaveBeenCalledWith(
        expect.objectContaining({ modelDir: `/state/${PHONON_SPEECH_MODEL_ID}` }),
      );
      expect(engines.native).not.toHaveBeenCalled();
      expect((yield* settings.getSettings).speechModelId).toBe(PHONON_SPEECH_MODEL_ID);
      const listed = (yield* speech.models(false)).models.find((model) => model.active);
      expect(listed?.id).toBe(PHONON_SPEECH_MODEL_ID);
    }).pipe(Effect.provide(speechLayer)),
  ),
);

it.effect("corrects Phonon text with the dictionary, including terms said aloud", () =>
  appleSilicon(
    Effect.gen(function* () {
      const speech = yield* SpeechService.SpeechService;
      ready.add(PHONON_SPEECH_MODEL_ID);
      engines.phonon.mockImplementationOnce(async () => ({
        ...(await engines.native("")),
        backend: "Apple Neural Engine",
        transcribe: async () => ({ text: "I dictate into P three code" }),
      }));
      const pcm = new Uint8Array(new Float32Array([0.25]).buffer);
      const text = yield* speech.transcribe(pcm, {
        ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
        speechCustomWords: [{ term: "P3 Code", aliases: [] }],
      });
      expect(text).toContain("P3 Code");
    }).pipe(Effect.provide(speechLayer)),
  ),
);

it.effect("keeps an installed Parakeet default and loads it with transcribe-cpp", () =>
  appleSilicon(
    Effect.gen(function* () {
      const speech = yield* SpeechService.SpeechService;
      ready.add(DEFAULT_SPEECH_MODEL_ID);
      ready.add(PHONON_SPEECH_MODEL_ID);
      const status = yield* speech.status;
      expect(status.supported && status.modelId).toBe(DEFAULT_SPEECH_MODEL_ID);
      const pcm = new Uint8Array(new Float32Array([0.25]).buffer);
      expect(yield* speech.transcribe(pcm, DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS)).toBe("CPU text");
      expect(engines.native).toHaveBeenCalledTimes(1);
      expect(engines.phonon).not.toHaveBeenCalled();
    }).pipe(Effect.provide(speechLayer)),
  ),
);
