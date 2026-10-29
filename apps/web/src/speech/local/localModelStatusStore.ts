import type { ExowattLocalVoiceModel } from "@t3tools/contracts/settings";
import { useSyncExternalStore } from "react";
import { backendVariantKey } from "./deviceCapabilities";
import {
  localTranscriptionClient,
  type LocalTranscriptionClientLike,
} from "./localTranscriptionClient";
import { localVoiceModelDefinition } from "./models";
import { PhononDownloadCancelledError, phononTranscriptionClient } from "./phononTranscription";
import type { AggregatedDownloadProgress } from "./progressAggregator";

export type LocalVoiceModelStatus =
  | { readonly kind: "unknown" }
  | { readonly kind: "checking" }
  | { readonly kind: "not-downloaded" }
  | { readonly kind: "downloading"; readonly progress: AggregatedDownloadProgress }
  | { readonly kind: "ready"; readonly sizeBytes: number }
  | { readonly kind: "deleting" }
  | { readonly kind: "error"; readonly message: string };

const UNKNOWN_STATUS: LocalVoiceModelStatus = { kind: "unknown" };

// Used only for a result that predates backend-aware completion markers (or
// a test fake that omits `backendVariant`); never written by the real worker.
const UNSPECIFIED_BACKEND_VARIANT = "unspecified";

/** The subset of the `Storage` interface the completion marker needs; satisfied by `localStorage` or a test fake. */
export type LocalVoiceReadyMarkerStore = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

/**
 * Keyed by model id *and* resolved backend variant (Whisper's weights differ
 * by backend). A pre-existing variant-less marker simply never matches here.
 */
function readyMarkerKey(modelId: ExowattLocalVoiceModel, backendVariant: string): string {
  return `p3.localVoiceModel.ready.${modelId}.${backendVariant}`;
}

/** Every backend variant this model could ever be downloaded under, for clearing markers on delete. */
function allBackendVariantsFor(modelId: ExowattLocalVoiceModel): readonly string[] {
  const model = localVoiceModelDefinition(modelId);
  return [
    backendVariantKey({ device: "webgpu", dtype: model.dtype.webgpu }),
    backendVariantKey({ device: "wasm", dtype: model.dtype.wasm }),
    UNSPECIFIED_BACKEND_VARIANT,
  ];
}

/** In a non-browser test environment (no `localStorage`), falls back to an in-memory map for the session. */
function createDefaultReadyMarkerStore(): LocalVoiceReadyMarkerStore {
  if (typeof localStorage !== "undefined") return localStorage;
  const memory = new Map<string, string>();
  return {
    getItem: (key) => memory.get(key) ?? null,
    setItem: (key, value) => void memory.set(key, value),
    removeItem: (key) => void memory.delete(key),
  };
}

/**
 * One reactive status per model, shared by the Settings UI (download/delete
 * buttons and progress bar) and the composer (which only uses local
 * transcription once a model's status here is `"ready"`; otherwise it keeps
 * using cloud, per the design note).
 */
type StatusStoreClient = LocalTranscriptionClientLike & {
  readonly cancelDownload?: (modelId: ExowattLocalVoiceModel) => Promise<void>;
};

/** Sends each model to the client that runs it: Phonon-2 to the desktop, the rest to the worker. */
export function routeLocalTranscriptionClient(
  route: (modelId: ExowattLocalVoiceModel) => StatusStoreClient,
): StatusStoreClient {
  return {
    status: (modelId) => route(modelId).status(modelId),
    download: (modelId, onProgress) => route(modelId).download(modelId, onProgress),
    deleteModel: (modelId) => route(modelId).deleteModel(modelId),
    cancelDownload: async (modelId) => route(modelId).cancelDownload?.(modelId),
  };
}

export class LocalModelStatusStore {
  private readonly transcriptionClient: StatusStoreClient;
  private readonly readyMarkers: LocalVoiceReadyMarkerStore;
  private readonly statuses = new Map<ExowattLocalVoiceModel, LocalVoiceModelStatus>();
  private readonly listeners = new Set<() => void>();
  // Shared by concurrent `refresh()` callers for the same model (including a
  // caller that only discovers the check already in flight, e.g. a recording
  // starting while an eager status check from mount is still running) so
  // they all wait for the one real check instead of racing or no-op'ing.
  private readonly inFlightRefreshes = new Map<ExowattLocalVoiceModel, Promise<void>>();

  constructor(
    client: StatusStoreClient,
    readyMarkers: LocalVoiceReadyMarkerStore = createDefaultReadyMarkerStore(),
  ) {
    this.transcriptionClient = client;
    this.readyMarkers = readyMarkers;
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  private set(modelId: ExowattLocalVoiceModel, status: LocalVoiceModelStatus): void {
    this.statuses.set(modelId, status);
    this.emit();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (modelId: ExowattLocalVoiceModel): LocalVoiceModelStatus => {
    return this.statuses.get(modelId) ?? UNKNOWN_STATUS;
  };

  isReady(modelId: ExowattLocalVoiceModel): boolean {
    return this.getSnapshot(modelId).kind === "ready";
  }

  /**
   * Shares its in-flight promise: a second `refresh()` for a model already
   * `"checking"` awaits that same check instead of starting another or
   * returning immediately with a stale answer.
   */
  async refresh(modelId: ExowattLocalVoiceModel): Promise<void> {
    const current = this.getSnapshot(modelId);
    if (current.kind === "downloading" || current.kind === "deleting") return;
    const existing = this.inFlightRefreshes.get(modelId);
    if (existing) return existing;
    const run = this.performRefresh(modelId);
    this.inFlightRefreshes.set(modelId, run);
    try {
      await run;
    } finally {
      this.inFlightRefreshes.delete(modelId);
    }
  }

  /**
   * `status()` still predicts webgpu whenever an adapter exists, even after
   * a past download's pipeline fell back to wasm (device-capability
   * detection alone can't see that). Fallback only ever goes webgpu -> wasm,
   * so the wasm variant's marker is the only other one that can count.
   */
  private resolveReadyVariant(
    modelId: ExowattLocalVoiceModel,
    predictedVariant: string,
  ): { readonly variant: string; readonly hasReadyMarker: boolean } {
    if (this.readyMarkers.getItem(readyMarkerKey(modelId, predictedVariant)) !== null) {
      return { variant: predictedVariant, hasReadyMarker: true };
    }
    const wasmVariant = backendVariantKey({
      device: "wasm",
      dtype: localVoiceModelDefinition(modelId).dtype.wasm,
    });
    if (
      predictedVariant !== wasmVariant &&
      this.readyMarkers.getItem(readyMarkerKey(modelId, wasmVariant)) !== null
    ) {
      return { variant: wasmVariant, hasReadyMarker: true };
    }
    return { variant: predictedVariant, hasReadyMarker: false };
  }

  private async performRefresh(modelId: ExowattLocalVoiceModel): Promise<void> {
    this.set(modelId, { kind: "checking" });
    try {
      const result = await this.transcriptionClient.status(modelId);
      if (result.inProgress) {
        // Re-attach to a download that outlived a reload (Phonon-2's runs in the desktop).
        void this.download(modelId);
        return;
      }
      // The desktop bridge already verifies download + preparation; trust
      // `cached` directly rather than also requiring the renderer-only
      // completion marker (see `LocalVoiceModelStatusResult.authoritative`).
      if (result.authoritative) {
        this.set(
          modelId,
          result.cached
            ? { kind: "ready", sizeBytes: result.sizeBytes }
            : { kind: "not-downloaded" },
        );
        return;
      }
      const predictedVariant = result.backendVariant ?? UNSPECIFIED_BACKEND_VARIANT;
      const { variant, hasReadyMarker } = this.resolveReadyVariant(modelId, predictedVariant);
      // `result.cached` is true once a download starts, not once it
      // finishes; require the marker `download()` only writes on success too.
      if (result.cached && hasReadyMarker) {
        this.set(modelId, { kind: "ready", sizeBytes: result.sizeBytes });
      } else {
        if (hasReadyMarker) this.readyMarkers.removeItem(readyMarkerKey(modelId, variant));
        this.set(modelId, { kind: "not-downloaded" });
      }
    } catch (error) {
      this.set(modelId, {
        kind: "error",
        message: error instanceof Error ? error.message : "Could not check the local model.",
      });
    }
  }

  async download(modelId: ExowattLocalVoiceModel): Promise<void> {
    const current = this.getSnapshot(modelId);
    if (current.kind === "downloading" || current.kind === "ready") return;
    this.set(modelId, { kind: "downloading", progress: { downloaded: 0, total: 0 } });
    try {
      const result = await this.transcriptionClient.download(modelId, (progress) => {
        this.set(modelId, { kind: "downloading", progress });
      });
      const key = readyMarkerKey(modelId, result.backendVariant ?? UNSPECIFIED_BACKEND_VARIANT);
      this.readyMarkers.setItem(key, "1");
      this.set(modelId, { kind: "ready", sizeBytes: result.sizeBytes });
    } catch (error) {
      if (error instanceof PhononDownloadCancelledError) {
        this.set(modelId, { kind: "not-downloaded" });
        return;
      }
      this.set(modelId, {
        kind: "error",
        message: error instanceof Error ? error.message : "Could not download the local model.",
      });
    }
  }

  /** Only Phonon-2's desktop download can be cancelled; worker downloads cannot (see the Settings row). */
  async cancelDownload(modelId: ExowattLocalVoiceModel): Promise<void> {
    if (this.getSnapshot(modelId).kind !== "downloading") return;
    await this.transcriptionClient.cancelDownload?.(modelId);
  }

  async delete(modelId: ExowattLocalVoiceModel): Promise<void> {
    const current = this.getSnapshot(modelId);
    if (current.kind === "deleting" || current.kind === "not-downloaded") return;
    this.set(modelId, { kind: "deleting" });
    try {
      await this.transcriptionClient.deleteModel(modelId);
      // The deleted model may have been marked ready under any backend
      // variant across past sessions; clear every possible key, not just the
      // currently-known one.
      for (const backendVariant of allBackendVariantsFor(modelId)) {
        this.readyMarkers.removeItem(readyMarkerKey(modelId, backendVariant));
      }
      this.set(modelId, { kind: "not-downloaded" });
    } catch (error) {
      this.set(modelId, {
        kind: "error",
        message: error instanceof Error ? error.message : "Could not delete the local model.",
      });
    }
  }
}

export const localModelStatusStore = new LocalModelStatusStore(
  routeLocalTranscriptionClient((modelId) =>
    localVoiceModelDefinition(modelId).runtime === "desktop-ane"
      ? phononTranscriptionClient
      : localTranscriptionClient,
  ),
);

export function useLocalVoiceModelStatus(modelId: ExowattLocalVoiceModel): LocalVoiceModelStatus {
  return useSyncExternalStore(localModelStatusStore.subscribe, () =>
    localModelStatusStore.getSnapshot(modelId),
  );
}

export function isLocalVoiceModelReady(modelId: ExowattLocalVoiceModel): boolean {
  return localModelStatusStore.isReady(modelId);
}
