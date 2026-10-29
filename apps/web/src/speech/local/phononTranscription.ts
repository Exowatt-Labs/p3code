import type { ExowattPhononBridge, ExowattPhononStatus } from "@t3tools/contracts";
import type { ExowattLocalVoiceModel } from "@t3tools/contracts/settings";
import {
  throwIfVoiceTranscriptionAborted,
  VoiceTranscriptionError,
} from "@t3tools/client-runtime/voice-input";

import type { LocalTranscriptionClientLike } from "./localTranscriptionClient";
import type { PartialTranscriptionEngine } from "./partialTranscriptionScheduler";
import type { AggregatedDownloadProgress } from "./progressAggregator";

/*
 * Exowatt: Phonon-2 runs in the desktop main process (native helper on the
 * Apple Neural Engine), not in the transformers.js worker. This adapts the
 * desktop bridge to the same client/transcriber shapes the worker models use.
 * See docs/internals/voice-input.md.
 */

export const PHONON_MODEL_ID = "phonon-2" satisfies ExowattLocalVoiceModel;
const FALLBACK_LOCAL_VOICE_MODEL: ExowattLocalVoiceModel = "moonshine-base";
const STATUS_POLL_MS = 500;

function phononBridge(): ExowattPhononBridge | undefined {
  return typeof window === "undefined" ? undefined : window.desktopBridge?.exowattPhonon;
}

let cachedAvailability: boolean | undefined;

/** Only the Apple silicon desktop app (macOS 15+) with the bundled helper offers Phonon-2. */
export function isPhononAvailable(
  bridge: ExowattPhononBridge | undefined = phononBridge(),
): boolean {
  if (!bridge) return false;
  cachedAvailability ??= bridge.isAvailable();
  return cachedAvailability;
}

/**
 * Phonon-2 is the default local model; on clients that cannot run it
 * (browsers, Linux, Windows, Intel Macs) the setting resolves to Moonshine.
 */
export function resolveLocalVoiceModel(
  setting: ExowattLocalVoiceModel,
  phononAvailable: boolean = isPhononAvailable(),
): ExowattLocalVoiceModel {
  return setting === PHONON_MODEL_ID && !phononAvailable ? FALLBACK_LOCAL_VOICE_MODEL : setting;
}

export class PhononDownloadCancelledError extends Error {
  override readonly name = "PhononDownloadCancelledError";
  constructor() {
    super("Download cancelled.");
  }
}

function progressFor(status: ExowattPhononStatus): AggregatedDownloadProgress | undefined {
  if (status.state === "downloading") {
    return { downloaded: status.downloadedBytes, total: status.totalBytes };
  }
  if (status.state === "preparing") return { downloaded: 1, total: 1, phase: "preparing" };
  return undefined;
}

type Sleep = (ms: number) => Promise<void>;
const sleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** `error`/`unavailable` are failures, not a successful status/deletion result; throw instead of flattening them. */
function throwIfFailed(status: ExowattPhononStatus): void {
  if (status.state === "error") throw new Error(status.message);
  if (status.state === "unavailable") throw new Error(status.reason);
}

/** `LocalTranscriptionClientLike` over the desktop bridge, for `LocalModelStatusStore`. */
export function createPhononTranscriptionClient(
  getBridge: () => ExowattPhononBridge | undefined = phononBridge,
  wait: Sleep = sleep,
): LocalTranscriptionClientLike & { cancelDownload(): Promise<void> } {
  const bridgeOrThrow = () => {
    const bridge = getBridge();
    if (!bridge || !isPhononAvailable(bridge)) {
      throw new Error("Phonon-2 needs the P3 Code desktop app on an Apple silicon Mac.");
    }
    return bridge;
  };
  return {
    async status() {
      const status = await bridgeOrThrow().getStatus();
      throwIfFailed(status);
      return {
        cached: status.state === "ready",
        sizeBytes: status.state === "ready" ? status.sizeBytes : 0,
        inProgress: status.state === "downloading" || status.state === "preparing",
        // The desktop already verifies download + preparation; no renderer marker needed.
        authoritative: true,
      };
    },
    // The desktop owns the download; follow its status until it settles.
    async download(_modelId, onProgress) {
      const bridge = bridgeOrThrow();
      let status = await bridge.download();
      for (;;) {
        switch (status.state) {
          case "ready":
            return { sizeBytes: status.sizeBytes };
          case "error":
            throw new Error(status.message);
          case "unavailable":
            throw new Error(status.reason);
          case "not-downloaded":
            throw new PhononDownloadCancelledError();
          case "downloading":
          case "preparing": {
            const progress = progressFor(status);
            if (progress) onProgress?.(progress);
            await wait(STATUS_POLL_MS);
            status = await bridge.getStatus();
          }
        }
      }
    },
    async deleteModel() {
      throwIfFailed(await bridgeOrThrow().deleteModel());
      return { freedBytes: 0 };
    },
    async cancelDownload() {
      await bridgeOrThrow().cancelDownload();
    },
  };
}

export const phononTranscriptionClient = createPhononTranscriptionClient();

function abortError(): VoiceTranscriptionError {
  return new VoiceTranscriptionError("cancelled", "Voice transcription was cancelled.");
}

/** Rejects the moment `signal` aborts; never resolves otherwise. */
function whenAborted(signal: AbortSignal): Promise<never> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(abortError()), { once: true });
  });
}

/**
 * 16 kHz mono PCM -> text through the desktop helper, raced against `signal`
 * so cancellation settles immediately; the helper's eventual reply is
 * discarded. Matches the `transcribe(pcm, signal)` shape live partials use.
 */
export async function transcribePcmWithPhonon(
  pcm16kMono: Float32Array,
  signal: AbortSignal,
  bridge: ExowattPhononBridge | undefined = phononBridge(),
): Promise<string> {
  throwIfVoiceTranscriptionAborted(signal);
  if (!bridge || !isPhononAvailable(bridge)) {
    throw new VoiceTranscriptionError(
      "transcription-failed",
      "Phonon-2 needs the P3 Code desktop app on an Apple silicon Mac.",
    );
  }
  const pending = bridge.transcribe(pcm16kMono).then(
    ({ text }) => text,
    (error: unknown) => {
      throw new VoiceTranscriptionError(
        "transcription-failed",
        "Phonon-2 transcription failed. Try again, or pick another model in Settings \u203a General \u203a Dictation.",
        { cause: error },
      );
    },
  );
  // Once the race settles (by cancellation), this result is discarded: avoid
  // an unhandled rejection from the helper call still running in the background.
  pending.catch(() => undefined);
  return Promise.race([pending, whenAborted(signal)]);
}

/**
 * Live-preview passes through the desktop helper. The scheduler never aborts a
 * pass (it awaits the in-flight one before the final), so none is passed on.
 */
export function createPhononPartialTranscriptionEngine(
  expectedPassLatencyMs: number | undefined,
  getBridge: () => ExowattPhononBridge | undefined = phononBridge,
): PartialTranscriptionEngine {
  const neverAborted = new AbortController().signal;
  return {
    transcribe: (pcm) => transcribePcmWithPhonon(pcm, neverAborted, getBridge()),
    ...(expectedPassLatencyMs === undefined ? {} : { expectedPassLatencyMs }),
  };
}

/** For tests: forget the cached availability. */
export function resetPhononAvailabilityForTests(): void {
  cachedAvailability = undefined;
}
