/**
 * The subset of transformers.js' `progress_callback` events we care about.
 * See `getModelFile` in `@huggingface/transformers/src/utils/hub.js`: each file
 * fires `initiate` once, zero or more `progress` events while streaming, and a
 * final `done` once complete.
 */
export type TransformersProgressEvent =
  | { readonly status: "initiate"; readonly file: string }
  | { readonly status: "download"; readonly file: string }
  | {
      readonly status: "progress";
      readonly file: string;
      readonly loaded: number;
      readonly total: number;
    }
  | { readonly status: "done"; readonly file: string };

export type AggregatedDownloadProgress = {
  readonly downloaded: number;
  readonly total: number;
  /** Set once the bytes are in and the model is being prepared (Phonon-2's one-time Neural Engine step). */
  readonly phase?: "preparing";
};

const EMPTY_PROGRESS: AggregatedDownloadProgress = { downloaded: 0, total: 0 };

/**
 * Sums `loaded`/`total` bytes across every file transformers.js is fetching for
 * one model load, so a multi-file model (e.g. a separate encoder and decoder)
 * reports one overall percentage instead of restarting at each file boundary.
 */
export class DownloadProgressAggregator {
  private readonly files = new Map<string, { loaded: number; total: number }>();

  update(event: TransformersProgressEvent): AggregatedDownloadProgress {
    switch (event.status) {
      case "progress":
        this.files.set(event.file, { loaded: event.loaded, total: event.total });
        break;
      case "done": {
        const existing = this.files.get(event.file);
        if (existing) this.files.set(event.file, { loaded: existing.total, total: existing.total });
        break;
      }
      case "initiate":
      case "download":
        if (!this.files.has(event.file)) this.files.set(event.file, { loaded: 0, total: 0 });
        break;
    }
    return this.snapshot();
  }

  snapshot(): AggregatedDownloadProgress {
    if (this.files.size === 0) return EMPTY_PROGRESS;
    let downloaded = 0;
    let total = 0;
    for (const file of this.files.values()) {
      downloaded += file.loaded;
      total += file.total;
    }
    return { downloaded, total };
  }
}

export function progressPercent(progress: AggregatedDownloadProgress): number {
  if (progress.total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((progress.downloaded / progress.total) * 100)));
}
