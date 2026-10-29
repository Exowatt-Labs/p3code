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
/** 10 minutes of 16 kHz mono float32: 10 * 60 * 16_000 * 4 bytes. */
const MAX_PCM_BYTES = 10 * 60 * 16_000 * 4;
const MIN_TRANSCRIBE_TIMEOUT_MS = 30_000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A `.compiling-<pid>.mlmodelc` staging dir the helper didn't get to clean up yet. */
function isStagingEntry(path: string): boolean {
  return path.split(NodePath.sep).some((segment) => segment.startsWith(".compiling-"));
}

async function directorySize(target: string): Promise<number> {
  let total = 0;
  const entries = await NodeFSP.readdir(target, { withFileTypes: true, recursive: true });
  for (const entry of entries) {
    if (entry.isFile() && !isStagingEntry(entry.parentPath)) {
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
  /**
   * `~/Library/Caches/p3-phonon-helper`: Core ML's own Neural Engine (E5RT)
   * compiler cache, keyed by the helper executable's name, not written
   * beside the model. `deleteModel` must clear it too, or a stale compiled
   * artifact survives a "delete and re-download".
   */
  readonly helperCacheDir: string;
  readonly idleMs?: number;
}

export class PhononDictation {
  private phase: Phase = { kind: "idle" };
  private helper: PhononHelperHandle | null = null;
  private work: Promise<void> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlight = 0;
  private tempDirReady: Promise<void> | null = null;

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
    switch (await this.preparedState()) {
      case "resume":
        // Downloaded, but the app quit before preparation finished: resume it.
        this.start({ downloaded: true });
        return { state: "preparing" };
      case "corrupt":
        // The marker says preparation finished, but the compiled model is
        // gone and the source package was already deleted once prepared:
        // unrecoverable without a fresh download. A resident helper still
        // serves the deleted model; stop it so the next download prepares anew.
        this.stopHelper();
        await downloader.deleteAll();
        return { state: "not-downloaded", totalBytes: downloader.totalBytes };
      case "ready":
        return { state: "ready", sizeBytes: await directorySize(downloader.modelDir) };
    }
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
    await NodeFSP.rm(this.input.helperCacheDir, { recursive: true, force: true });
    this.phase = { kind: "idle" };
    return this.getStatus();
  }

  async transcribe(pcm: Uint8Array): Promise<ExowattPhononTranscription> {
    // Clearing synchronously, before any await, keeps a timer armed by an
    // earlier transcribe from ever firing while this one is getting set up
    // (or, via the in-flight count below, while it is running).
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.inFlight++;
    try {
      const ready =
        this.isAvailable &&
        this.phase.kind === "idle" &&
        (await this.input.downloader.isComplete()) &&
        (await this.isPrepared());
      if (!ready) throw new Error("Phonon-2 is not ready on this Mac yet.");
      if (pcm.byteLength % 4 !== 0) throw new Error("Expected float32 PCM.");
      if (pcm.byteLength > MAX_PCM_BYTES) {
        throw new Error(
          `Dictation clip is too long (${String(pcm.byteLength)} bytes; the limit is ${String(MAX_PCM_BYTES)} bytes, about 10 minutes).`,
        );
      }
      const helper = this.ensureHelper();
      await this.ensureTempDir();
      const pcmPath = NodePath.join(this.input.tempDir, `${NodeCrypto.randomUUID()}.f32`);
      await NodeFSP.writeFile(pcmPath, pcm);
      const audioMs = (pcm.byteLength / 4 / 16_000) * 1000;
      const timeoutMs = Math.max(MIN_TRANSCRIBE_TIMEOUT_MS, 3 * audioMs);
      try {
        return await this.withTranscribeTimeout(helper.transcribePcmFile(pcmPath), timeoutMs);
      } finally {
        await NodeFSP.rm(pcmPath, { force: true });
      }
    } finally {
      this.inFlight--;
      if (this.inFlight === 0) this.armIdleTimer();
    }
  }

  /** A stuck transcribe would otherwise hold the helper (and the caller) forever. */
  private async withTranscribeTimeout<T>(pending: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        this.stopHelper();
        reject(new Error(`Phonon-2 transcription timed out after ${String(Math.round(ms))}ms.`));
      }, ms);
      timer.unref?.();
    });
    try {
      return await Promise.race([pending, timeout]);
    } finally {
      clearTimeout(timer);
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

  /** Wipes any PCM files a crashed prior run left behind, once per process. */
  private ensureTempDir(): Promise<void> {
    this.tempDirReady ??= NodeFSP.rm(this.input.tempDir, { recursive: true, force: true }).then(
      async () => {
        await NodeFSP.mkdir(this.input.tempDir, { recursive: true });
      },
    );
    return this.tempDirReady;
  }

  private async isPrepared(): Promise<boolean> {
    return (await this.preparedState()) === "ready";
  }

  /** `resume`: never finished. `corrupt`: marker without the compiled model it should guard. */
  private async preparedState(): Promise<"ready" | "resume" | "corrupt"> {
    const hasMarker = await NodeFSP.stat(
      NodePath.join(this.input.downloader.modelDir, PREPARED_MARKER),
    ).then(
      () => true,
      () => false,
    );
    if (!hasMarker) return "resume";
    return (await this.hasCompiledModel()) ? "ready" : "corrupt";
  }

  private hasCompiledModel(): Promise<boolean> {
    const compiledName = `${this.input.sourcePackage.replace(/\.mlpackage$/, "")}.mlmodelc`;
    return NodeFSP.stat(NodePath.join(this.input.downloader.modelDir, compiledName)).then(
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
