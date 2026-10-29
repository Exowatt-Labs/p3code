// @effect-diagnostics globalTimers:off -- The idle timer that stops the helper fires outside any Effect fiber.
// @effect-diagnostics nodeBuiltinImport:off -- Plain-TypeScript core of the Phonon service, tested against temp dirs and a fake helper.
// Exowatt: owns Phonon-2 dictation in the desktop main process: the model
// download, the one-time Neural Engine preparation, and the resident helper
// that transcribes. Plain TypeScript so it can be tested with a fake fetch and
// a fake helper; DesktopPhonon wraps it as an Effect service.
import type { ExowattPhononStatus, ExowattPhononTranscription } from "@t3tools/contracts";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { PhononDownloadAbortedError, type PhononModelDownloader } from "./PhononModelDownloader.ts";

export interface PhononHelperHandle {
  readonly ready: Promise<unknown>;
  readonly isRunning: boolean;
  transcribePcmFile(pcmPath: string): Promise<ExowattPhononTranscription>;
  onExit(listener: (error: Error) => void): () => void;
  stop(): void;
}

export type PhononAvailability =
  | { readonly available: true }
  | { readonly available: false; readonly reason: string };

type Phase =
  | { readonly kind: "idle" }
  | {
      readonly kind: "downloading";
      readonly controller: AbortController;
      downloadedBytes: number;
      readonly totalBytes: number;
    }
  | { readonly kind: "preparing" }
  | { readonly kind: "error"; readonly message: string };

const PREPARED_MARKER = ".p3-neural-engine-prepared";
const DEFAULT_IDLE_MS = 10 * 60 * 1000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function directorySize(target: string): Promise<number> {
  let total = 0;
  const entries = await NodeFSP.readdir(target, { withFileTypes: true, recursive: true });
  for (const entry of entries) {
    if (entry.isFile()) {
      total += (await NodeFSP.stat(NodePath.join(entry.parentPath, entry.name))).size;
    }
  }
  return total;
}

/** Phonon-2 needs the Neural Engine and Core ML's macOS 15 multifunction models. */
export function resolvePhononAvailability(input: {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  /** `os.release()`: Darwin 24 is macOS 15. */
  readonly darwinRelease: string;
  readonly helperPath: string | null;
}): PhononAvailability {
  if (input.platform !== "darwin") return { available: false, reason: "Phonon-2 needs macOS." };
  if (input.arch !== "arm64") {
    return { available: false, reason: "Phonon-2 needs a Mac with Apple silicon." };
  }
  if (Number.parseInt(input.darwinRelease, 10) < 24) {
    return { available: false, reason: "Phonon-2 needs macOS 15 or later." };
  }
  if (!input.helperPath) {
    return { available: false, reason: "This build does not include the Phonon helper." };
  }
  return { available: true };
}

export interface PhononDictationInput {
  readonly availability: PhononAvailability;
  readonly downloader: PhononModelDownloader;
  readonly startHelper: (modelDir: string) => PhononHelperHandle;
  readonly tempDir: string;
  /** Folder inside the model removed once the compiled copy is ready. */
  readonly sourcePackage: string;
  readonly idleMs?: number;
}

export class PhononDictation {
  private phase: Phase = { kind: "idle" };
  private helper: PhononHelperHandle | null = null;
  private work: Promise<void> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly input: PhononDictationInput;

  constructor(input: PhononDictationInput) {
    this.input = input;
  }

  get isAvailable(): boolean {
    return this.input.availability.available;
  }

  async getStatus(): Promise<ExowattPhononStatus> {
    const availability = this.input.availability;
    if (!availability.available) return { state: "unavailable", reason: availability.reason };
    const phase = this.phase;
    switch (phase.kind) {
      case "downloading":
        return {
          state: "downloading",
          downloadedBytes: phase.downloadedBytes,
          totalBytes: phase.totalBytes,
        };
      case "preparing":
        return { state: "preparing" };
      case "error":
        return { state: "error", message: phase.message };
      case "idle":
        break;
    }
    const { downloader } = this.input;
    if (!(await downloader.isComplete())) {
      return { state: "not-downloaded", totalBytes: downloader.totalBytes };
    }
    if (!(await this.isPrepared())) {
      // Downloaded, but the app quit before preparation finished: resume it.
      this.start({ downloaded: true });
      return { state: "preparing" };
    }
    return { state: "ready", sizeBytes: await directorySize(downloader.modelDir) };
  }

  /** Starts the download and preparation, or joins the one in flight. */
  async download(): Promise<ExowattPhononStatus> {
    if (this.isAvailable) this.start({ downloaded: false });
    return this.getStatus();
  }

  async cancelDownload(): Promise<ExowattPhononStatus> {
    if (this.phase.kind === "downloading") this.phase.controller.abort();
    await this.work?.catch(() => undefined);
    return this.getStatus();
  }

  async deleteModel(): Promise<ExowattPhononStatus> {
    if (this.phase.kind === "downloading") this.phase.controller.abort();
    this.stopHelper();
    await this.work?.catch(() => undefined);
    await this.input.downloader.deleteAll();
    this.phase = { kind: "idle" };
    return this.getStatus();
  }

  async transcribe(pcm: Uint8Array): Promise<ExowattPhononTranscription> {
    const ready =
      this.isAvailable &&
      this.phase.kind === "idle" &&
      (await this.input.downloader.isComplete()) &&
      (await this.isPrepared());
    if (!ready) throw new Error("Phonon-2 is not ready on this Mac yet.");
    if (pcm.byteLength % 4 !== 0) throw new Error("Expected float32 PCM.");
    const helper = this.ensureHelper();
    await NodeFSP.mkdir(this.input.tempDir, { recursive: true });
    const pcmPath = NodePath.join(this.input.tempDir, `${NodeCrypto.randomUUID()}.f32`);
    await NodeFSP.writeFile(pcmPath, pcm);
    try {
      return await helper.transcribePcmFile(pcmPath);
    } finally {
      await NodeFSP.rm(pcmPath, { force: true });
      this.armIdleTimer();
    }
  }

  /** Resolves once any download or preparation in flight has finished. */
  async settled(): Promise<void> {
    await this.work?.catch(() => undefined);
  }

  dispose(): void {
    if (this.phase.kind === "downloading") this.phase.controller.abort();
    this.stopHelper();
  }

  private start(hint: { readonly downloaded: boolean }): void {
    if (this.work) return;
    this.work = this.run(hint).finally(() => {
      this.work = null;
    });
  }

  private async run(hint: { readonly downloaded: boolean }): Promise<void> {
    const { downloader } = this.input;
    // Set before the first await so callers see the work as started.
    const controller = new AbortController();
    const phase: Phase = {
      kind: "downloading",
      controller,
      downloadedBytes: 0,
      totalBytes: downloader.totalBytes,
    };
    this.phase = hint.downloaded ? { kind: "preparing" } : phase;
    try {
      if (!(await downloader.isComplete())) {
        this.phase = phase;
        await downloader.download(controller.signal, (progress) => {
          phase.downloadedBytes = progress.downloadedBytes;
        });
      }
      this.phase = { kind: "preparing" };
      // The first load at this path prepares the encoder for the Neural Engine
      // (about a minute); the helper stays resident for the first dictation.
      const helper = this.ensureHelper();
      await helper.ready;
      // The helper loads the compiled .mlmodelc beside it from now on; the
      // source package is a second ~320 MB copy of the weights.
      await NodeFSP.rm(NodePath.join(downloader.modelDir, this.input.sourcePackage), {
        recursive: true,
        force: true,
      });
      await NodeFSP.writeFile(NodePath.join(downloader.modelDir, PREPARED_MARKER), "");
      this.phase = { kind: "idle" };
      this.armIdleTimer();
    } catch (error) {
      if (this.phase.kind === "preparing") this.stopHelper();
      this.phase =
        error instanceof PhononDownloadAbortedError
          ? { kind: "idle" }
          : { kind: "error", message: errorMessage(error) };
    }
  }

  private isPrepared(): Promise<boolean> {
    return NodeFSP.stat(NodePath.join(this.input.downloader.modelDir, PREPARED_MARKER)).then(
      () => true,
      () => false,
    );
  }

  private ensureHelper(): PhononHelperHandle {
    if (this.helper?.isRunning) return this.helper;
    const helper = this.input.startHelper(this.input.downloader.modelDir);
    helper.onExit(() => {
      if (this.helper === helper) this.helper = null;
    });
    this.helper = helper;
    return helper;
  }

  /** The model takes ~0.4 s to reload once prepared, so idle memory is not worth holding. */
  private armIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.stopHelper(), this.input.idleMs ?? DEFAULT_IDLE_MS);
    this.idleTimer.unref?.();
  }

  private stopHelper(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.helper?.stop();
    this.helper = null;
  }
}
