import type { ExowattLocalVoiceModel } from "@t3tools/contracts/settings";
import { useSyncExternalStore } from "react";
import {
  localTranscriptionClient,
  type LocalTranscriptionClientLike,
} from "./localTranscriptionClient";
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

/** The subset of the `Storage` interface the completion marker needs; satisfied by `localStorage` or a test fake. */
export type LocalVoiceReadyMarkerStore = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

function readyMarkerKey(modelId: ExowattLocalVoiceModel): string {
  return `p3.localVoiceModel.ready.${modelId}`;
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
export class LocalModelStatusStore {
  private readonly transcriptionClient: LocalTranscriptionClientLike;
  private readonly readyMarkers: LocalVoiceReadyMarkerStore;
  private readonly statuses = new Map<ExowattLocalVoiceModel, LocalVoiceModelStatus>();
  private readonly listeners = new Set<() => void>();

  constructor(
    client: LocalTranscriptionClientLike,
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

  async refresh(modelId: ExowattLocalVoiceModel): Promise<void> {
    const current = this.getSnapshot(modelId);
    if (
      current.kind === "checking" ||
      current.kind === "downloading" ||
      current.kind === "deleting"
    ) {
      return;
    }
    this.set(modelId, { kind: "checking" });
    try {
      const result = await this.transcriptionClient.status(modelId);
      // Cache Storage having *some* entries for the repo (`result.cached`)
      // only means a download started, not that it finished - a page refresh
      // mid-download otherwise reads as "ready". The completion marker is
      // only ever written after `download()` resolves successfully, so
      // require both; a stale marker with no matching cache entries (e.g. the
      // browser evicted the cache) is cleared rather than reported ready.
      const hasReadyMarker = this.readyMarkers.getItem(readyMarkerKey(modelId)) !== null;
      if (result.cached && hasReadyMarker) {
        this.set(modelId, { kind: "ready", sizeBytes: result.sizeBytes });
      } else {
        if (hasReadyMarker) this.readyMarkers.removeItem(readyMarkerKey(modelId));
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
      this.readyMarkers.setItem(readyMarkerKey(modelId), "1");
      this.set(modelId, { kind: "ready", sizeBytes: result.sizeBytes });
    } catch (error) {
      this.set(modelId, {
        kind: "error",
        message: error instanceof Error ? error.message : "Could not download the local model.",
      });
    }
  }

  async delete(modelId: ExowattLocalVoiceModel): Promise<void> {
    const current = this.getSnapshot(modelId);
    if (current.kind === "deleting" || current.kind === "not-downloaded") return;
    this.set(modelId, { kind: "deleting" });
    try {
      await this.transcriptionClient.deleteModel(modelId);
      this.readyMarkers.removeItem(readyMarkerKey(modelId));
      this.set(modelId, { kind: "not-downloaded" });
    } catch (error) {
      this.set(modelId, {
        kind: "error",
        message: error instanceof Error ? error.message : "Could not delete the local model.",
      });
    }
  }
}

export const localModelStatusStore = new LocalModelStatusStore(localTranscriptionClient);

export function useLocalVoiceModelStatus(modelId: ExowattLocalVoiceModel): LocalVoiceModelStatus {
  return useSyncExternalStore(localModelStatusStore.subscribe, () =>
    localModelStatusStore.getSnapshot(modelId),
  );
}

export function isLocalVoiceModelReady(modelId: ExowattLocalVoiceModel): boolean {
  return localModelStatusStore.isReady(modelId);
}
