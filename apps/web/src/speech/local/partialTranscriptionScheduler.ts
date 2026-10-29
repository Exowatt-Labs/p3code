/**
 * Pseudo-streaming preview for local dictation (docs/internals/voice-input.md
 * "Streaming"): a preview only. The caller (`browserVoiceInput.ts`) decides
 * the final transcript from `getAccumulated()`, independently of this.
 */

import { DEFAULT_SILENCE_RMS, maxFrameRms, rms } from "./audioEnergy";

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
  /** Per-engine practical single-pass length; see `LocalVoiceModelDefinition.streamingWindowSeconds`. */
  readonly windowSeconds?: number;
  readonly sampleRate?: number;
  /** RMS below this is treated as silence. Plain energy gate, no VAD model. */
  readonly silenceRms?: number;
  /** Consecutive passes slower than `maxIntervalMs`, or that fail outright, before partials stop entirely. */
  readonly giveUpAfterConsecutiveSlowPasses?: number;
};

const DEFAULTS = {
  baseIntervalMs: 1_000,
  maxIntervalMs: 4_000,
  windowSeconds: 20,
  sampleRate: 16_000,
  silenceRms: DEFAULT_SILENCE_RMS,
  giveUpAfterConsecutiveSlowPasses: 2,
  /** How far back "now" the silence gate looks, so it reacts to the newest audio, not the mean since a (possibly backed-off) last pass. */
  gateWindowMs: 400,
  /** How much of a committed pass's own tail must already be quiet for its end to count as a real pause boundary. */
  commitBoundaryMs: 250,
  /** Frame size for detecting a brief loud burst inside a single `push()` chunk; see `hasUntranscribedSpeech` (mirrors the tail-silence check's own frame sizing - audioEnergy.maxFrameRms). */
  untranscribedSpeechFrameMs: 200,
};

function joinText(prefix: string, next: string): string {
  const trimmedNext = next.trim();
  if (!prefix) return trimmedNext;
  if (!trimmedNext) return prefix;
  return `${prefix} ${trimmedNext}`;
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
  private readonly gateWindowSamples: number;
  private readonly commitBoundarySamples: number;
  private readonly untranscribedSpeechFrameSamples: number;

  private chunks: Float32Array[] = [];
  private totalSamples = 0;
  private committedOffset = 0;
  private committedText = "";
  /** Start offset of the most recently completed pass; a pause only commits when this equals `committedOffset` (no uncommitted audio was skipped by the rolling window). */
  private lastPassStartOffset = 0;
  private lastPassEndOffset = 0;
  private lastPassText = "";
  private inFlight = false;
  private currentIntervalMs: number;
  private consecutiveSlowPasses = 0;
  private stopped = true;
  private gaveUp = false;
  /** A closing pass (see `maybeRunClosingPass`) has been issued since the last commit or ordinary loud-path pass; guards against re-issuing one every tick through a long silence. */
  private closingPassIssued = false;
  /** A loud frame arrived (via `push`) since the last pass started, even if the gate's current 400ms tail has since gone quiet - e.g. a reply as brief as "yes" landing entirely between two ticks. Lets `maybeRunClosingPass` bridge that speech into a pass even before any ordinary pass has ever run. Cleared when a pass starts (its range covers everything pushed so far). */
  private hasUntranscribedSpeech = false;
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
    this.sampleRate = options.sampleRate ?? DEFAULTS.sampleRate;
    this.windowSamples = Math.round(
      (options.windowSeconds ?? DEFAULTS.windowSeconds) * this.sampleRate,
    );
    this.silenceRms = options.silenceRms ?? DEFAULTS.silenceRms;
    this.giveUpAfterConsecutiveSlowPasses =
      options.giveUpAfterConsecutiveSlowPasses ?? DEFAULTS.giveUpAfterConsecutiveSlowPasses;
    this.gateWindowSamples = Math.round((DEFAULTS.gateWindowMs / 1_000) * this.sampleRate);
    this.commitBoundarySamples = Math.round((DEFAULTS.commitBoundaryMs / 1_000) * this.sampleRate);
    this.untranscribedSpeechFrameSamples = Math.round(
      (DEFAULTS.untranscribedSpeechFrameMs / 1_000) * this.sampleRate,
    );
    this.currentIntervalMs = this.baseIntervalMs;
  }

  /** Begins scheduling passes. Call once per recording, after `push` starts receiving audio. */
  start(): void {
    this.chunks = [];
    this.totalSamples = 0;
    this.committedOffset = 0;
    this.committedText = "";
    this.lastPassStartOffset = 0;
    this.lastPassEndOffset = 0;
    this.lastPassText = "";
    this.inFlight = false;
    this.currentIntervalMs = this.baseIntervalMs;
    this.consecutiveSlowPasses = 0;
    this.gaveUp = false;
    this.closingPassIssued = false;
    this.hasUntranscribedSpeech = false;
    this.stopped = false;
    this.scheduleNext();
  }

  /** Appends newly captured 16 kHz mono PCM. */
  push(chunk: Float32Array): void {
    if (chunk.length === 0) return;
    this.chunks.push(chunk);
    this.totalSamples += chunk.length;
    // Cost scales with this chunk, not the total recording: a running flag
    // updated incrementally, not a rescan of everything pushed so far.
    if (
      !this.hasUntranscribedSpeech &&
      maxFrameRms(chunk, this.untranscribedSpeechFrameSamples) >= this.silenceRms
    ) {
      this.hasUntranscribedSpeech = true;
    }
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

  /** The `[start, end)` samples, clamped to pushed audio. Walks `chunks` from the tail so cost scales with the requested range, not the total recording length (ticks read small near-tail ranges). */
  private extractRange(start: number, end: number): Float32Array {
    const clampedEnd = Math.max(0, Math.min(end, this.totalSamples));
    const clampedStart = Math.max(0, Math.min(start, clampedEnd));
    const length = clampedEnd - clampedStart;
    const result = new Float32Array(length);
    if (length === 0) return result;

    let chunkEnd = this.totalSamples;
    for (let index = this.chunks.length - 1; index >= 0; index--) {
      if (chunkEnd <= clampedStart) break;
      const chunk = this.chunks[index]!;
      const chunkStart = chunkEnd - chunk.length;
      const sliceStart = Math.max(clampedStart, chunkStart);
      const sliceEnd = Math.min(clampedEnd, chunkEnd);
      if (sliceEnd > sliceStart) {
        result.set(
          chunk.subarray(sliceStart - chunkStart, sliceEnd - chunkStart),
          sliceStart - clampedStart,
        );
      }
      chunkEnd = chunkStart;
      if (chunkStart <= clampedStart) break;
    }
    return result;
  }

  /** Returns whether it actually committed the pending pass. */
  private commitPendingPassOnPause(): boolean {
    if (!this.lastPassText.trim()) return false;
    // A rolling-window pass that starts after `committedOffset` skipped some
    // uncommitted audio; committing it would drop that audio silently.
    if (this.lastPassStartOffset !== this.committedOffset) return false;
    // The pass's own trailing audio must already be quiet, so the commit
    // boundary is a real pause, not an arbitrary rolling-window cut.
    const boundaryTail = this.extractRange(
      this.lastPassEndOffset - this.commitBoundarySamples,
      this.lastPassEndOffset,
    );
    if (rms(boundaryTail) >= this.silenceRms) return false;

    this.committedText = joinText(this.committedText, this.lastPassText);
    this.committedOffset = this.lastPassEndOffset;
    this.lastPassText = "";
    this.closingPassIssued = false;
    this.onPartial(this.committedText);
    return true;
  }

  /**
   * An ordinary pass always ends right where the gate just read loud, so it
   * can never itself satisfy the quiet-boundary check; without this, a pause
   * never commits. Runs one pass to "now" (already quiet) so the next tick
   * can commit it - once per committed offset, and only within the window.
   */
  private maybeRunClosingPass(windowEnd: number): void {
    if (this.closingPassIssued) return;
    const hasPendingPass = this.lastPassEndOffset > this.committedOffset;
    // Nothing has ever been transcribed past the committed offset (e.g. the
    // recording is silent from the start) and nothing loud was ever pushed
    // since: there is no speech a closing pass needs to bridge into one.
    if (!hasPendingPass && !this.hasUntranscribedSpeech) return;
    const uncommittedSpan = windowEnd - this.committedOffset;
    if (uncommittedSpan <= 0 || uncommittedSpan > this.windowSamples) return;
    this.closingPassIssued = true;
    this.runPass(this.committedOffset, windowEnd);
  }

  private tick(): void {
    if (this.stopped || this.gaveUp) return;
    this.scheduleNext();
    if (this.inFlight) return;

    const windowEnd = this.totalSamples;
    // Gate on the newest ~400ms, not the mean over a (possibly backed-off,
    // long) gap: a long gap can mix a real pause with speech elsewhere in it.
    // Also doubles as the "anything new" check, bounded instead of O(gap).
    const gateStart = Math.max(this.lastPassEndOffset, windowEnd - this.gateWindowSamples);
    const recentTail = this.extractRange(gateStart, windowEnd);
    if (recentTail.length === 0) return;

    if (rms(recentTail) < this.silenceRms) {
      if (this.commitPendingPassOnPause()) return;
      this.maybeRunClosingPass(windowEnd);
      return;
    }

    this.closingPassIssued = false;
    const sendStart = Math.max(this.committedOffset, windowEnd - this.windowSamples);
    this.runPass(sendStart, windowEnd);
  }

  private runPass(sendStart: number, windowEnd: number): void {
    const samples = this.extractRange(sendStart, windowEnd);

    this.inFlight = true;
    this.hasUntranscribedSpeech = false;
    this.lastPassStartOffset = sendStart;
    const startedAt = this.deps.now();
    const { promise, resolve } = Promise.withResolvers<void>();
    this.inFlightSettled = promise;
    this.deps.engine
      .transcribe(samples)
      .then(
        (text) => {
          // A stopped scheduler's result could resurrect stale text for a
          // recording that already ended.
          if (this.stopped) return;
          this.lastPassEndOffset = windowEnd;
          this.lastPassText = text;
          this.onPartial(joinText(this.committedText, text));
          this.handlePassLatency(this.deps.now() - startedAt);
        },
        () => {
          // A failed partial pass is silently dropped: the final full-audio
          // transcription is the one that must succeed, not every preview.
          // It still counts toward giving up, the same as a too-slow pass.
          if (this.stopped) return;
          this.handlePassFailure();
        },
      )
      .finally(() => {
        this.inFlight = false;
        resolve();
      });
  }

  private giveUp(): void {
    this.gaveUp = true;
    if (this.timer !== null) {
      this.deps.clearTimeout(this.timer);
      this.timer = null;
    }
    // Lets the waveform return instead of leaving a frozen, no-longer-updating preview.
    this.onPartial("");
  }

  private handlePassFailure(): void {
    this.consecutiveSlowPasses += 1;
    if (this.consecutiveSlowPasses >= this.giveUpAfterConsecutiveSlowPasses) this.giveUp();
  }

  private handlePassLatency(elapsedMs: number): void {
    if (elapsedMs > this.maxIntervalMs) {
      this.consecutiveSlowPasses += 1;
      if (this.consecutiveSlowPasses >= this.giveUpAfterConsecutiveSlowPasses) {
        this.giveUp();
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
