import type { ExowattLocalVoiceModel } from "@t3tools/contracts/settings";
import type { AggregatedDownloadProgress } from "./progressAggregator";

/** Everything the main thread sends the worker. Every request carries a unique `id`. */
export type LocalVoiceWorkerRequest =
  | { readonly id: number; readonly type: "status"; readonly modelId: ExowattLocalVoiceModel }
  | { readonly id: number; readonly type: "download"; readonly modelId: ExowattLocalVoiceModel }
  | {
      readonly id: number;
      readonly type: "transcribe";
      readonly modelId: ExowattLocalVoiceModel;
      readonly sampleRate: number;
      readonly audio: Float32Array;
    }
  | { readonly id: number; readonly type: "delete"; readonly modelId: ExowattLocalVoiceModel };

/**
 * Distributive version of `Omit<LocalVoiceWorkerRequest, "id">`: plain `Omit`
 * is not distributive over a union, so it collapses to only the properties
 * every variant shares (dropping `sampleRate`/`audio`, unique to `transcribe`).
 */
export type LocalVoiceWorkerRequestWithoutId = LocalVoiceWorkerRequest extends infer Request
  ? Request extends { readonly id: number }
    ? Omit<Request, "id">
    : never
  : never;

export type LocalVoiceModelStatusResult = {
  readonly cached: boolean;
  readonly sizeBytes: number;
  /**
   * Which device/dtype combination this check resolved to (e.g.
   * `webgpu:encoder_model=q4f16,...` vs `wasm:encoder_model=q8,...`).
   * Optional only so older fakes/tests that predate backend-aware
   * completion markers keep compiling; a real worker response always sets it.
   */
  readonly backendVariant?: string;
  /** A download or preparation is already running elsewhere (Phonon-2's desktop download). */
  readonly inProgress?: boolean;
  /**
   * Set by Phonon-2's desktop bridge: trust `cached` directly rather than
   * also requiring the worker-only completion marker, which a renderer may
   * never have written (e.g. across a reload, or a brand new profile).
   */
  readonly authoritative?: boolean;
};

export type LocalVoiceDownloadResult = {
  readonly sizeBytes: number;
  /** The backend/dtype variant actually downloaded; see `LocalVoiceModelStatusResult`. */
  readonly backendVariant?: string;
};

export type LocalVoiceDeleteResult = {
  readonly freedBytes: number;
};

/** Everything the worker sends back. `progress` messages are not request responses: no `id` reply is expected for them. */
export type LocalVoiceWorkerResponse =
  | {
      readonly id: number;
      readonly type: "status-result";
      readonly result: LocalVoiceModelStatusResult;
    }
  | {
      readonly id: number;
      readonly type: "download-progress";
      readonly progress: AggregatedDownloadProgress;
    }
  | {
      readonly id: number;
      readonly type: "download-result";
      readonly result: LocalVoiceDownloadResult;
    }
  | { readonly id: number; readonly type: "transcribe-result"; readonly text: string }
  | { readonly id: number; readonly type: "delete-result"; readonly result: LocalVoiceDeleteResult }
  | {
      readonly id: number;
      readonly type: "error";
      readonly message: string;
      /** Set only for errors the client must re-surface as a specific `VoiceTranscriptionError`, e.g. `"model-unavailable"`. */
      readonly code?: string;
    };
