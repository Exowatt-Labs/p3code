import type { ExowattLocalVoiceModel } from "@t3tools/contracts/settings";

/**
 * Per-module-file dtype selection transformers.js' `pipeline()` accepts
 * directly. Kept as a plain `Record<string, string>` here (rather than
 * importing transformers.js' own `DataType` union) so this module stays
 * loadable outside the lazy `@huggingface/transformers` chunk; the worker
 * casts it at the one call site that needs the narrower type.
 */
export type LocalVoiceModelDtypeConfig = Record<string, string>;

export type LocalVoiceModelDefinition = {
  readonly id: ExowattLocalVoiceModel;
  readonly label: string;
  /** Hugging Face repo id; fetched on demand, never bundled. */
  readonly repo: string;
  readonly language: "English" | "Multilingual";
  readonly license: string;
  readonly approxSizeBytes: number;
  /** dtype per device backend. wasm has no fp16 support, so it falls back to int8. */
  readonly dtype: {
    readonly webgpu: LocalVoiceModelDtypeConfig;
    readonly wasm: LocalVoiceModelDtypeConfig;
  };
  /** Whether the webgpu dtype needs the `shader-f16` adapter feature. */
  readonly requiresShaderF16ForWebgpu: boolean;
};

export const LOCAL_VOICE_MODELS: Readonly<
  Record<ExowattLocalVoiceModel, LocalVoiceModelDefinition>
> = {
  "moonshine-base": {
    id: "moonshine-base",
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
  },
  "whisper-large-v3-turbo": {
    id: "whisper-large-v3-turbo",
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
  },
};

export function localVoiceModelDefinition(id: ExowattLocalVoiceModel): LocalVoiceModelDefinition {
  return LOCAL_VOICE_MODELS[id];
}
