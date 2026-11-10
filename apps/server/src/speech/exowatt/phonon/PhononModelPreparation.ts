// @effect-diagnostics nodeBuiltinImport:off -- Plain-TypeScript model folder lifecycle, tested against temp dirs and a fake helper.
// Exowatt: installs Phonon-2 for the phonon-coreml speech engine: the pinned
// multi-file download, then the one-time Neural Engine compile. The source
// mlpackage is dropped once the compiled .mlmodelc sits beside it.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { PhononDownloadProgress, PhononModelDownloader } from "./PhononModelDownloader.ts";

export interface PhononPreparingHelper {
  readonly ready: Promise<unknown>;
  stop(): void;
}

const PREPARED_MARKER = ".p3-neural-engine-prepared";

const exists = (target: string) =>
  NodeFSP.stat(target).then(
    () => true,
    () => false,
  );

export class PhononModelPreparation {
  private readonly input: {
    readonly downloader: PhononModelDownloader;
    /** Folder inside the model removed once the compiled copy is ready. */
    readonly sourcePackage: string;
    /**
     * `~/Library/Caches/p3-phonon-helper`: Core ML's own Neural Engine (E5RT)
     * compiler cache, keyed by the helper executable's name, not written beside
     * the model. Removal clears it too, or a stale artifact survives a re-download.
     */
    readonly helperCacheDir: string;
    readonly startHelper: (modelDir: string) => PhononPreparingHelper;
  };

  constructor(input: PhononModelPreparation["input"]) {
    this.input = input;
  }

  get modelDir(): string {
    return this.input.downloader.modelDir;
  }

  get totalBytes(): number {
    return this.input.downloader.totalBytes;
  }

  private get compiledPath(): string {
    return NodePath.join(
      this.modelDir,
      `${this.input.sourcePackage.replace(/\.mlpackage$/, "")}.mlmodelc`,
    );
  }

  /** Downloaded, compiled for the Neural Engine, and the compiled model still present. */
  async isPrepared(): Promise<boolean> {
    return (
      (await this.input.downloader.isComplete()) &&
      (await exists(NodePath.join(this.modelDir, PREPARED_MARKER))) &&
      (await exists(this.compiledPath))
    );
  }

  async download(
    signal: AbortSignal,
    progress: {
      readonly onProgress?: (downloaded: number) => void;
      readonly onVerificationStart?: () => void;
    } = {},
  ): Promise<string> {
    if (await this.isPrepared()) return this.modelDir;
    const { downloader } = this.input;
    // A marker without its compiled model is unrecoverable: the source package
    // was already dropped, so start from a fresh download.
    if (
      (await downloader.isComplete()) &&
      (await exists(NodePath.join(this.modelDir, PREPARED_MARKER)))
    ) {
      await downloader.deleteAll();
    }
    await downloader.download(signal, (update: PhononDownloadProgress) =>
      progress.onProgress?.(update.downloadedBytes),
    );
    progress.onProgress?.(downloader.totalBytes);
    signal.throwIfAborted();
    // The first load at this path prepares the encoder for the Neural Engine (about a minute).
    progress.onVerificationStart?.();
    const helper = this.input.startHelper(this.modelDir);
    const stop = () => helper.stop();
    signal.addEventListener("abort", stop, { once: true });
    try {
      await helper.ready;
    } finally {
      signal.removeEventListener("abort", stop);
      helper.stop();
    }
    signal.throwIfAborted();
    // The helper loads the compiled .mlmodelc from now on; the package is a second ~320 MB copy.
    await NodeFSP.rm(NodePath.join(this.modelDir, this.input.sourcePackage), {
      recursive: true,
      force: true,
    });
    await NodeFSP.writeFile(NodePath.join(this.modelDir, PREPARED_MARKER), "");
    return this.modelDir;
  }

  async remove(): Promise<void> {
    await this.input.downloader.deleteAll();
    await NodeFSP.rm(this.input.helperCacheDir, { recursive: true, force: true });
  }
}
