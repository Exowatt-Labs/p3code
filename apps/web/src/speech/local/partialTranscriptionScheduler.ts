/**
 * Pseudo-streaming for local dictation: while recording, periodically
 * re-transcribe the tail of the PCM captured so far and report the newest
 * result as a provisional preview. See docs/internals/voice-input.md
 * ("Streaming") for the design this implements.
 *
 * Windowing: the window starts at the committed offset (0 until a pause is
 * detected) and runs to "now". Once that window would exceed `windowSeconds`
 * worth of audio, passes send only the most recent `windowSeconds` of audio
 * (a rolling window) instead of ever-growing audio, so each pass stays within
 * Moonshine's practical per-call length. When a pause (near-silence) is
 * detected after at least one pass has completed, that pass's result is
 * folded into a committed prefix and the window restarts from the pause, so
 * a long utterance accumulates stable text instead of re-sending it forever.
 *
 * Concurrency: at most one inference is ever in flight. A tick that fires
 * while a pass is still running is dropped outright (not queued) so partials
 * never pile up behind a slow device.
 *
 * Engine-agnostic by design: the scheduler only knows `PartialTranscriptionEngine`
 * (one inference call over 16 kHz mono PCM), not the transformers.js worker
 * client. Today's only implementation routes through the existing local-dictation
 * worker (see `browserVoiceInput.ts`); a future native engine (e.g. an Apple
 * Neural Engine helper) plugs in behind the same seam with no scheduler changes.
 */

export type PartialTranscriptionEngine = {
  /** One inference pass over 16 kHz mono PCM. */
  readonly transcribe: (pcm: Float32Array) => Promise<string>;
  /**
   * Optional hint for this engine's typical pass latency, so a future tuning
   * could pick a tighter starting interval for a fast native engine. Unused
   * today: the scheduler always starts at `baseIntervalMs` and adapts from
   * measured latency.
   */
  readonly expectedPassLatencyMs?: number;
};

export type PartialTranscriptionClock = {
  readonly now: () => number;
  readonly setTimeout: (callback: () => void, ms: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
};

export type PartialTranscriptionSchedulerDeps = PartialTranscriptionClock & {
  readonly engine: PartialTranscriptionEngine;
};

export type PartialTranscriptionSchedulerOptions = {
  readonly onPartial: (text: string) => void;
  readonly baseIntervalMs?: number;
  readonly maxIntervalMs?: number;
  readonly windowSeconds?: number;
  readonly sampleRate?: number;
  /** RMS below this is treated as silence. Plain energy gate, no VAD model. */
  readonly silenceRms?: number;
  /** Consecutive passes slower than `maxIntervalMs` before partials stop entirely. */
  readonly giveUpAfterConsecutiveSlowPasses?: number;
};

const DEFAULTS = {
  baseIntervalMs: 1_000,
  maxIntervalMs: 4_000,
  windowSeconds: 20,
  sampleRate: 16_000,
  silenceRms: 0.01,
  giveUpAfterConsecutiveSlowPasses: 2,
};

function joinText(prefix: string, next: string): string {
  const trimmedNext = next.trim();
  if (!prefix) return trimmedNext;
  if (!trimmedNext) return prefix;
  return `${prefix} ${trimmedNext}`;
}

function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSquares = 0;
  for (const sample of samples) sumSquares += sample * sample;
  return Math.sqrt(sumSquares / samples.length);
}

export type PartialTranscriptionAccumulated = {
  /** Text already committed to a stable prefix (from a pass that ended in a pause). */
  readonly committedText: string;
  /** Sample offset (in the pushed PCM stream) the committed text covers up to. */
  readonly committedOffsetSamples: number;
};

export class PartialTranscriptionScheduler {
  private readonly deps: PartialTranscriptionSchedulerDeps;
  private readonly onPartial: (text: string) => void;
  private readonly baseIntervalMs: number;
  private readonly maxIntervalMs: number;
  private readonly windowSamples: number;
  private readonly sampleRate: number;
  private readonly silenceRms: number;
  private readonly giveUpAfterConsecutiveSlowPasses: number;

  private chunks: Float32Array[] = [];
  private totalSamples = 0;
  private committedOffset = 0;
  private committedText = "";
  private lastPassEndOffset = 0;
  private lastPassText = "";
  private inFlight = false;
  private currentIntervalMs: number;
  private consecutiveSlowPasses = 0;
  private stopped = true;
  private gaveUp = false;
  private timer: unknown = null;
  private inFlightSettled: Promise<void> = Promise.resolve();

  constructor(
    deps: PartialTranscriptionSchedulerDeps,
    options: PartialTranscriptionSchedulerOptions,
  ) {
    this.deps = deps;
    this.onPartial = options.onPartial;
    this.baseIntervalMs = options.baseIntervalMs ?? DEFAULTS.baseIntervalMs;
    this.maxIntervalMs = options.maxIntervalMs ?? DEFAULTS.maxIntervalMs;
    this.windowSamples = Math.round(
      (options.windowSeconds ?? DEFAULTS.windowSeconds) *
        (options.sampleRate ?? DEFAULTS.sampleRate),
    );
    this.sampleRate = options.sampleRate ?? DEFAULTS.sampleRate;
    this.silenceRms = options.silenceRms ?? DEFAULTS.silenceRms;
    this.giveUpAfterConsecutiveSlowPasses =
      options.giveUpAfterConsecutiveSlowPasses ?? DEFAULTS.giveUpAfterConsecutiveSlowPasses;
    this.currentIntervalMs = this.baseIntervalMs;
  }

  /** Begins scheduling passes. Call once per recording, after `push` starts receiving audio. */
  start(): void {
    this.chunks = [];
    this.totalSamples = 0;
    this.committedOffset = 0;
    this.committedText = "";
    this.lastPassEndOffset = 0;
    this.lastPassText = "";
    this.inFlight = false;
    this.currentIntervalMs = this.baseIntervalMs;
    this.consecutiveSlowPasses = 0;
    this.gaveUp = false;
    this.stopped = false;
    this.scheduleNext();
  }

  /** Appends newly captured 16 kHz mono PCM. */
  push(chunk: Float32Array): void {
    if (chunk.length === 0) return;
    this.chunks.push(chunk);
    this.totalSamples += chunk.length;
  }

  /** Stops scheduling and resolves once any in-flight pass has settled, so a caller can safely start the final full-audio pass. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== null) {
      this.deps.clearTimeout(this.timer);
      this.timer = null;
    }
    await this.inFlightSettled;
  }

  /** The stable prefix accumulated so far, and how much of the pushed audio it covers. Empty/0 if the window never overflowed. */
  getAccumulated(): PartialTranscriptionAccumulated {
    return { committedText: this.committedText, committedOffsetSamples: this.committedOffset };
  }

  private scheduleNext(): void {
    if (this.stopped || this.gaveUp) return;
    this.timer = this.deps.setTimeout(() => this.tick(), this.currentIntervalMs);
  }

  private extractRange(start: number, end: number): Float32Array {
    const clampedStart = Math.max(0, start);
    const clampedEnd = Math.max(clampedStart, end);
    const result = new Float32Array(clampedEnd - clampedStart);
    let cursor = 0;
    let offset = 0;
    for (const chunk of this.chunks) {
      const chunkStart = offset;
      const chunkEnd = offset + chunk.length;
      offset = chunkEnd;
      const sliceStart = Math.max(clampedStart, chunkStart);
      const sliceEnd = Math.min(clampedEnd, chunkEnd);
      if (sliceEnd <= sliceStart) continue;
      result.set(chunk.subarray(sliceStart - chunkStart, sliceEnd - chunkStart), cursor);
      cursor += sliceEnd - sliceStart;
      if (offset >= clampedEnd) break;
    }
    return result;
  }

  private commitPendingPassOnPause(): void {
    if (!this.lastPassText.trim()) return;
    this.committedText = joinText(this.committedText, this.lastPassText);
    this.committedOffset = this.lastPassEndOffset;
    this.lastPassText = "";
    this.onPartial(this.committedText);
  }

  private tick(): void {
    if (this.stopped || this.gaveUp) return;
    this.scheduleNext();
    if (this.inFlight) return;

    const windowEnd = this.totalSamples;
    const newAudio = this.extractRange(this.lastPassEndOffset, windowEnd);
    if (newAudio.length === 0) return;

    if (rms(newAudio) < this.silenceRms) {
      this.commitPendingPassOnPause();
      return;
    }

    const sendStart = Math.max(this.committedOffset, windowEnd - this.windowSamples);
    const samples = this.extractRange(sendStart, windowEnd);

    this.inFlight = true;
    const startedAt = this.deps.now();
    const { promise, resolve } = Promise.withResolvers<void>();
    this.inFlightSettled = promise;
    this.deps.engine
      .transcribe(samples)
      .then(
        (text) => {
          this.lastPassEndOffset = windowEnd;
          this.lastPassText = text;
          this.onPartial(joinText(this.committedText, text));
          this.handlePassLatency(this.deps.now() - startedAt);
        },
        () => {
          // A failed partial pass is silently dropped: the final full-audio
          // transcription is the one that must succeed, not every preview.
        },
      )
      .finally(() => {
        this.inFlight = false;
        resolve();
      });
  }

  private handlePassLatency(elapsedMs: number): void {
    if (elapsedMs > this.maxIntervalMs) {
      this.consecutiveSlowPasses += 1;
      if (this.consecutiveSlowPasses >= this.giveUpAfterConsecutiveSlowPasses) {
        this.gaveUp = true;
        if (this.timer !== null) {
          this.deps.clearTimeout(this.timer);
          this.timer = null;
        }
        return;
      }
    } else {
      this.consecutiveSlowPasses = 0;
    }

    if (elapsedMs > this.currentIntervalMs) {
      this.currentIntervalMs = Math.min(this.maxIntervalMs, this.currentIntervalMs * 2);
    } else {
      this.currentIntervalMs = this.baseIntervalMs;
    }
  }
}
