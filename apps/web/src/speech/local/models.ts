import type { ExowattLocalVoiceModel } from "@t3tools/contracts/settings";

// Plain string record, not transformers.js' own `DataType` union, so this
// module stays loadable outside the lazy `@huggingface/transformers` chunk.
export type LocalVoiceModelDtypeConfig = Record<string, string>;

/** transformers.js automatic-speech-recognition pipeline options for chunking audio longer than a model's own single-call limit. */
export type AsrChunkingOptions = {
  readonly chunk_length_s: number;
  readonly stride_length_s: number;
};

export type LocalVoiceModelDefinition = {
  readonly id: ExowattLocalVoiceModel;
  /** `web-worker`: transformers.js in this client. `desktop-ane`: the desktop app's native helper. */
  readonly runtime: "web-worker" | "desktop-ane";
  readonly label: string;
  /** Hugging Face repo id; fetched on demand, never bundled. */
  readonly repo: string;
  readonly language: "English" | "Multilingual";
  readonly license: string;
  /** Shown in Settings before the language and licence, e.g. the hardware it runs on. */
  readonly runsOn?: string;
  readonly approxSizeBytes: number;
  /** dtype per device backend. wasm has no fp16 support, so it falls back to int8. */
  readonly dtype: {
    readonly webgpu: LocalVoiceModelDtypeConfig;
    readonly wasm: LocalVoiceModelDtypeConfig;
  };
  /** Whether the webgpu dtype needs the `shader-f16` adapter feature. */
  readonly requiresShaderF16ForWebgpu: boolean;
  /** Practical single-pass length in seconds (docs/internals/voice-input.md "Streaming"): the final transcript is one full-audio pass at or under this, prefix+tail only above it. */
  readonly streamingWindowSeconds: number;
  /** Typical single live-preview pass latency, passed to the scheduler as `PartialTranscriptionEngine.expectedPassLatencyMs`. */
  readonly expectedPassLatencyMs?: number;
  /**
   * transformers.js pipeline options for audio longer than this model's own
   * per-call limit, or `null` if it has none. Whisper only processes ~30s per
   * call and silently truncates anything beyond that without `chunk_length_s`/
   * `stride_length_s`; Moonshine has no such limit.
   */
  readonly longFormChunking: AsrChunkingOptions | null;
};

export const LOCAL_VOICE_MODELS: Readonly<
  Record<ExowattLocalVoiceModel, LocalVoiceModelDefinition>
> = {
  "moonshine-base": {
    id: "moonshine-base",
    runtime: "web-worker",
    label: "Moonshine Base",
    repo: "onnx-community/moonshine-base-ONNX",
    language: "English",
    license: "MIT",
    approxSizeBytes: 154 * 1024 * 1024,
    dtype: {
      webgpu: { encoder_model: "fp32", decoder_model_merged: "q4" },
      wasm: { encoder_model: "fp32", decoder_model_merged: "q4" },
    },
    requiresShaderF16ForWebgpu: false,
    streamingWindowSeconds: 20,
    longFormChunking: null,
  },
  "whisper-large-v3-turbo": {
    id: "whisper-large-v3-turbo",
    runtime: "web-worker",
    label: "Whisper Large v3 Turbo",
    repo: "onnx-community/whisper-large-v3-turbo",
    language: "Multilingual",
    license: "MIT",
    approxSizeBytes: 560 * 1024 * 1024,
    dtype: {
      webgpu: { encoder_model: "q4f16", decoder_model_merged: "q4f16" },
      // No fp16 support on wasm; q8 is the closest quantized equivalent of the
      // legacy transformers.js v2 "quantized" dtype.
      wasm: { encoder_model: "q8", decoder_model_merged: "q8" },
    },
    requiresShaderF16ForWebgpu: true,
    streamingWindowSeconds: 20,
    longFormChunking: { chunk_length_s: 30, stride_length_s: 5 },
  },
  // Parakeet TDT 0.6B v3 derivative on the Apple Neural Engine (Open ASR
  // English WER ~5.2%), run by the desktop main process; see
  // docs/internals/voice-input.md. No transformers.js dtypes apply.
  "phonon-2": {
    id: "phonon-2",
    runtime: "desktop-ane",
    label: "Phonon-2",
    repo: "FermionResearch/Phonon-2-CoreML",
    language: "English",
    license: "CC-BY-4.0",
    runsOn: "Apple Neural Engine",
    approxSizeBytes: 345_012_107,
    dtype: { webgpu: {}, wasm: {} },
    requiresShaderF16ForWebgpu: false,
    // The helper windows long audio itself, so this bounds per-pass cost, not
    // correctness: a preview pass over a minute of audio is still a few
    // hundred ms on the Neural Engine, and most dictations get one full final
    // pass with no prefix+tail seam.
    streamingWindowSeconds: 60,
    expectedPassLatencyMs: 50,
    longFormChunking: null,
  },
};

export function localVoiceModelDefinition(id: ExowattLocalVoiceModel): LocalVoiceModelDefinition {
  return LOCAL_VOICE_MODELS[id];
}

/** The transformers.js ASR pipeline call options for a model: its `longFormChunking` options verbatim, or `{}` (no extra options) for a model with none. */
export function asrPipelineOptions(
  model: LocalVoiceModelDefinition,
): AsrChunkingOptions | Record<string, never> {
  return model.longFormChunking ?? {};
}
