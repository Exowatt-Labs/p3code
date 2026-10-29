import * as Schema from "effect/Schema";

/**
 * Exowatt: on-device Phonon-2 dictation, run by the desktop main process on
 * Apple silicon Macs (see docs/internals/voice-input.md).
 */
export const ExowattPhononStatusSchema = Schema.Union([
  Schema.Struct({ state: Schema.Literal("unavailable"), reason: Schema.String }),
  Schema.Struct({ state: Schema.Literal("not-downloaded"), totalBytes: Schema.Number }),
  Schema.Struct({
    state: Schema.Literal("downloading"),
    downloadedBytes: Schema.Number,
    totalBytes: Schema.Number,
  }),
  /** One-time Neural Engine preparation after download (about a minute). */
  Schema.Struct({ state: Schema.Literal("preparing") }),
  Schema.Struct({ state: Schema.Literal("ready"), sizeBytes: Schema.Number }),
  Schema.Struct({ state: Schema.Literal("error"), message: Schema.String }),
]);
export type ExowattPhononStatus = typeof ExowattPhononStatusSchema.Type;

/** 16 kHz mono float32 little-endian samples. */
export const ExowattPhononTranscribeInputSchema = Schema.Struct({ pcm: Schema.Uint8Array });

export const ExowattPhononTranscriptionSchema = Schema.Struct({
  text: Schema.String,
  ms: Schema.Number,
});
export type ExowattPhononTranscription = typeof ExowattPhononTranscriptionSchema.Type;

export interface ExowattPhononBridge {
  /** False off darwin-arm64, before macOS 15, or when the helper is missing. */
  readonly isAvailable: () => boolean;
  readonly getStatus: () => Promise<ExowattPhononStatus>;
  /** Starts (or joins) the download and Neural Engine preparation; poll `getStatus`. */
  readonly download: () => Promise<ExowattPhononStatus>;
  readonly cancelDownload: () => Promise<ExowattPhononStatus>;
  readonly deleteModel: () => Promise<ExowattPhononStatus>;
  readonly transcribe: (pcm16kMono: Float32Array) => Promise<ExowattPhononTranscription>;
}
