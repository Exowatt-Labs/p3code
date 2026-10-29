/* eslint-disable unicorn/require-post-message-target-origin -- AudioWorklet MessagePort APIs are not Window messaging APIs. */
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { VoiceTranscriptionHttpError } from "@t3tools/client-runtime/state/exowatt-voice-transcription";
import {
  VoiceTranscriptionError,
  type VoiceRecorder,
  type VoiceTranscriber,
} from "@t3tools/client-runtime/voice-input";
import type {
  ExowattLocalVoiceModel,
  ExowattVoiceTranscriptionEngine,
} from "@t3tools/contracts/settings";

import workletUrl from "./pcmWorklet.ts?worker&url";
import { DEFAULT_SILENCE_RMS, maxFrameRms } from "./local/audioEnergy";
import { isLocalVoiceModelReady, localModelStatusStore } from "./local/localModelStatusStore";
import { transcribeSamplesLocally } from "./local/localVoiceTranscriber";
import { localVoiceModelDefinition } from "./local/models";
import {
  PartialTranscriptionScheduler,
  type PartialTranscriptionAccumulated,
  type PartialTranscriptionSchedulerDeps,
  type PartialTranscriptionSchedulerOptions,
} from "./local/partialTranscriptionScheduler";
import { localTranscriptionClient } from "./local/localTranscriptionClient";
import { decodeMonoPcmWav, encodeMonoPcmWav } from "./pcmWav";
import { transcribeVoiceWav } from "./voiceTranscriptionAdapter";

function joinCommittedText(prefix: string, next: string): string {
  const trimmedNext = next.trim();
  if (!prefix) return trimmedNext;
  if (!trimmedNext) return prefix;
  return `${prefix} ${trimmedNext}`;
}

/** Decodes a recorded WAV for transcription, wrapping a decode failure the same way `transcribeWavLocally` does. */
function decodeWavForTranscription(wav: Uint8Array): { sampleRate: number; samples: Float32Array } {
  try {
    return decodeMonoPcmWav(wav);
  } catch (error) {
    throw new VoiceTranscriptionError(
      "transcription-failed",
      "Could not read the recorded audio.",
      {
        cause: error,
      },
    );
  }
}

/** Marks an Error's message as the server's own text, safe to show the user as-is. */
const VOICE_TRANSCRIPTION_HTTP_CODE = "voice-transcription-http";

const toTranscribeError = (error: unknown): Error => {
  if (error instanceof VoiceTranscriptionHttpError) {
    return Object.assign(new Error(error.message), { code: VOICE_TRANSCRIPTION_HTTP_CODE });
  }
  return error instanceof Error ? error : new Error(String(error));
};

const MAX_RECORDING_SECONDS = 5 * 60;

/** Frame size for the tail-silence check: a tail is only skipped if every ~200ms frame in it is quiet, so a short final word deep in a long silence is never washed out by the mean (see audioEnergy.maxFrameRms). */
const TAIL_SILENCE_FRAME_MS = 200;

type StopWaiter = { readonly resolve: () => void; readonly reject: (error: Error) => void };

/** The scheduler surface this platform actually drives - narrowed from the concrete class so a test can inject a fake instance (see `createPartialTranscriptionScheduler` and browserVoiceInput.test.ts's stale-scheduler-guard test). */
type PartialTranscriptionSchedulerInstance = Pick<
  PartialTranscriptionScheduler,
  "start" | "stop" | "push" | "getAccumulated"
>;

type PartialTranscriptionSchedulerFactory = (
  deps: PartialTranscriptionSchedulerDeps,
  options: PartialTranscriptionSchedulerOptions,
) => PartialTranscriptionSchedulerInstance;

export function createBrowserVoiceInputPlatform(input: {
  readonly prepared: PreparedConnection;
  readonly getMicrophoneId: () => string | undefined;
  readonly getVoiceTranscriptionEngine: () => ExowattVoiceTranscriptionEngine;
  readonly getLocalVoiceModelId: () => ExowattLocalVoiceModel;
  /** Live-while-speaking preview, local dictation only. See docs/internals/voice-input.md "Streaming". */
  readonly getVoiceLivePreviewEnabled: () => boolean;
  readonly onLevel: (level: number) => void;
  readonly onPartial: (text: string | null) => void;
  readonly onDurationLimit: () => void;
  readonly onError: (message: string) => void;
  /** Test-only seam: production always omits this and gets the real scheduler. */
  readonly createPartialTranscriptionScheduler?: PartialTranscriptionSchedulerFactory;
}): {
  readonly recorder: VoiceRecorder;
  readonly transcriber: VoiceTranscriber;
  readonly requestPermission: () => Promise<{
    readonly granted: boolean;
    readonly canAskAgain: boolean;
  }>;
  readonly cancelRecording: () => Promise<void>;
  readonly deleteRecording: (uri: string) => void;
} {
  let stream: MediaStream | undefined;
  let recordingUri: string | null = null;
  let recordingSequence = 0;
  const recordings = new Map<string, Uint8Array>();
  let chunks: Float32Array<ArrayBuffer>[] = [];
  let audioContext: AudioContext | undefined;
  let worklet: AudioWorkletNode | undefined;
  let durationTimer: ReturnType<typeof setTimeout> | undefined;
  let transcriptionSignal: AbortSignal | undefined;
  let stopped: StopWaiter | undefined;
  let permissionGeneration = 0;
  // Set once per recording by `transcriber.prepare()`, read by `recorder.record()` to decide
  // whether to run the partial-transcription scheduler; `recorder.stop()` captures the
  // scheduler's accumulated prefix so `transcriber.transcribe()` can use it for the final pass.
  let livePreviewModelId: ExowattLocalVoiceModel | null = null;
  const createScheduler: PartialTranscriptionSchedulerFactory =
    input.createPartialTranscriptionScheduler ??
    ((deps, options) => new PartialTranscriptionScheduler(deps, options));
  let scheduler: PartialTranscriptionSchedulerInstance | null = null;
  // Outlives `scheduler` being nulled, so a caller that didn't itself trigger
  // the drain (e.g. a second `cleanupCapture()` in the same cancel) can still
  // await the real one - see `cancelRecording`.
  let schedulerDrain: Promise<void> = Promise.resolve();
  // Keyed by recording uri (not a single most-recent slot) so a stale entry
  // can never be read for the wrong recording, and is cleared together with
  // the recording it belongs to.
  const accumulatedAtStopByUri = new Map<string, PartialTranscriptionAccumulated>();

  const stopTracks = () => {
    stream?.getTracks().forEach((track) => track.stop());
    stream = undefined;
  };

  const cleanupCapture = () => {
    if (durationTimer !== undefined) clearTimeout(durationTimer);
    durationTimer = undefined;
    worklet?.disconnect();
    worklet?.port.close();
    worklet = undefined;
    stopTracks();
    void audioContext?.close();
    audioContext = undefined;
    stopped?.resolve();
    stopped = undefined;
    input.onLevel(0);
    // Synchronous on purpose (also called from `recorder.stop()`'s own path,
    // which already awaits the scheduler directly); the promise is retained
    // in `schedulerDrain` so `cancelRecording` can still await the drain
    // before the voice session is actually released.
    if (scheduler) schedulerDrain = scheduler.stop();
    scheduler = null;
    input.onPartial(null);
  };

  const requestPermission = async () => {
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        return { granted: false, canAskAgain: false };
      }
      if (!stream) {
        const generation = permissionGeneration;
        const microphoneId = input.getMicrophoneId();
        const acquiredStream = await navigator.mediaDevices.getUserMedia({
          audio: microphoneId
            ? { deviceId: { exact: microphoneId }, channelCount: 1 }
            : { channelCount: 1 },
        });
        if (generation !== permissionGeneration) {
          acquiredStream.getTracks().forEach((track) => track.stop());
          return { granted: false, canAskAgain: true };
        }
        stream = acquiredStream;
      }
      return { granted: true, canAskAgain: true };
    } catch (error) {
      const name = error instanceof DOMException ? error.name : "";
      return {
        granted: false,
        canAskAgain: name !== "NotAllowedError" && name !== "PermissionDeniedError",
      };
    }
  };

  const recorder: VoiceRecorder = {
    get uri() {
      return recordingUri;
    },
    prepareToRecordAsync: async () => {
      const signal = transcriptionSignal;
      if (!signal) throw new Error("Voice transcription is not prepared.");
      if (signal.aborted) throw new DOMException("The operation was aborted.", "AbortError");
      if (!stream) {
        const permission = await requestPermission();
        if (!permission.granted) throw new Error("Microphone access is required for voice input.");
      }
      if (recordingUri) {
        recordings.delete(recordingUri);
        accumulatedAtStopByUri.delete(recordingUri);
      }
      recordingUri = null;
      chunks = [];
      // Fire-and-forget: this is the start of a new recording, so there is no
      // final transcription left to protect from the previous scheduler.
      void scheduler?.stop();
      scheduler = null;
      try {
        const context = new AudioContext();
        audioContext = context;
        await context.audioWorklet.addModule(workletUrl);
        if (signal.aborted) throw new DOMException("The operation was aborted.", "AbortError");
        const node = new AudioWorkletNode(context, "t3-pcm-capture", { channelCount: 1 });
        worklet = node;
        node.port.onmessage = ({
          data,
        }: MessageEvent<Float32Array<ArrayBuffer> | "stopped" | "limit">) => {
          if (signal.aborted) return;
          if (data === "stopped") {
            stopped?.resolve();
            return;
          }
          if (data === "limit") {
            input.onDurationLimit();
            return;
          }
          let energy = 0;
          for (const value of data) energy += value * value;
          input.onLevel(Math.min(1, Math.sqrt(energy / Math.max(1, data.length)) * 4));
          chunks.push(data);
          scheduler?.push(data);
        };
        node.onprocessorerror = () => {
          stopped?.reject(new Error("Microphone processing failed."));
          input.onError("Microphone processing failed.");
        };
        for (const track of stream!.getTracks()) {
          track.addEventListener("ended", () => input.onError("The microphone disconnected."), {
            once: true,
          });
        }
        context.createMediaStreamSource(stream!).connect(node);
        // The processor emits silence, so connecting to destination keeps the
        // graph scheduled without routing microphone audio to the speakers.
        node.connect(context.destination);
        await context.resume();
        if (signal.aborted) throw new DOMException("The operation was aborted.", "AbortError");
      } catch (error) {
        cleanupCapture();
        throw error;
      }
    },
    record: ({ forDuration }) => {
      worklet?.port.postMessage("start");
      if (livePreviewModelId && input.getVoiceLivePreviewEnabled()) {
        const modelId = livePreviewModelId;
        const instance: PartialTranscriptionSchedulerInstance = createScheduler(
          {
            now: () => Date.now(),
            setTimeout: (callback, ms) => setTimeout(callback, ms),
            clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
            // The transformers.js worker client is today's only local-dictation
            // engine; a future native engine (e.g. an Apple Neural Engine helper)
            // implements this same `PartialTranscriptionEngine` shape instead.
            engine: {
              transcribe: (samples) =>
                localTranscriptionClient.transcribe(modelId, 16_000, samples),
            },
          },
          {
            windowSeconds: localVoiceModelDefinition(modelId).streamingWindowSeconds,
            onPartial: (text) => {
              // A second layer against a stale partial: even if a stopped
              // scheduler's own guard ever missed one, only the scheduler that
              // is still this recording's active one may reach the platform.
              if (scheduler !== instance) return;
              input.onPartial(text.length > 0 ? text : null);
            },
          },
        );
        scheduler = instance;
        scheduler.start();
      }
      durationTimer = setTimeout(
        input.onDurationLimit,
        Math.min(forDuration, MAX_RECORDING_SECONDS) * 1_000,
      );
    },
    stop: async () => {
      if (!worklet) {
        cleanupCapture();
        return;
      }
      if (transcriptionSignal?.aborted) {
        cleanupCapture();
        return;
      }
      const pending = new Promise<void>((resolve, reject) => {
        stopped = { resolve, reject };
      });
      const timeout = setTimeout(
        () => stopped?.reject(new Error("Microphone capture did not stop.")),
        5_000,
      );
      worklet.port.postMessage("stop");
      try {
        await pending;
        let accumulated: PartialTranscriptionAccumulated | null = null;
        if (scheduler) {
          // Stopped before the final pass: no inference overlaps the one
          // `transcriber.transcribe` is about to start.
          await scheduler.stop();
          accumulated = scheduler.getAccumulated();
        }
        if (chunks.length > 0) {
          const wav = encodeMonoPcmWav(chunks, 16_000);
          recordingUri = `memory:voice-recording-${++recordingSequence}`;
          recordings.set(recordingUri, wav);
          if (accumulated) accumulatedAtStopByUri.set(recordingUri, accumulated);
        }
      } finally {
        clearTimeout(timeout);
        chunks = [];
        cleanupCapture();
      }
    },
  };

  const transcriber: VoiceTranscriber = {
    prepare: async ({ signal }) => {
      transcriptionSignal = signal;
      // Re-read the engine and readiness at the start of every recording: a
      // setting or a download that finished mid-session takes effect on the
      // next "start", never mid-flight. Until the chosen model is ready, keep
      // using cloud rather than failing a recording outright.
      const localModelId = input.getLocalVoiceModelId();
      const engine = input.getVoiceTranscriptionEngine();
      // After a page reload the status store starts "unknown" until Settings
      // is opened; catch up with one cheap status check. Also await a check
      // already in flight ("checking", e.g. the eager refresh on mount) via
      // `refresh()`'s shared promise, so `useLocal` never decides early.
      const statusKind = localModelStatusStore.getSnapshot(localModelId).kind;
      if (engine === "local" && (statusKind === "unknown" || statusKind === "checking")) {
        await localModelStatusStore.refresh(localModelId);
      }
      const useLocal = engine === "local" && isLocalVoiceModelReady(localModelId);
      livePreviewModelId = useLocal ? localModelId : null;
      return {
        locale: "en-US",
        transcribe: async (uri, options) => {
          const wav = recordings.get(uri);
          if (!wav) throw new Error("Voice recording is no longer available.");
          try {
            if (useLocal) {
              const { sampleRate, samples } = decodeWavForTranscription(wav);
              const durationSeconds = samples.length / sampleRate;
              const practicalWindowSeconds =
                localVoiceModelDefinition(localModelId).streamingWindowSeconds;
              const accumulated = accumulatedAtStopByUri.get(uri) ?? null;
              // Design rule (docs/internals/voice-input.md "Streaming"): always one
              // full pass within the model's practical length, even with a
              // committed prefix; prefix+tail only above that length.
              if (
                durationSeconds > practicalWindowSeconds &&
                accumulated &&
                accumulated.committedText.length > 0
              ) {
                const tail = samples.subarray(
                  Math.min(accumulated.committedOffsetSamples, samples.length),
                );
                // The tail may be nothing but the trailing silence the live
                // preview already paused on: skip re-transcribing it. Gate on
                // the loudest ~200ms frame, not the tail's mean RMS, so a
                // short quiet final word isn't averaged away by a long pause.
                const tailFrameLength = Math.round((TAIL_SILENCE_FRAME_MS / 1_000) * sampleRate);
                if (maxFrameRms(tail, tailFrameLength) < DEFAULT_SILENCE_RMS) {
                  return accumulated.committedText;
                }
                const tailText = await transcribeSamplesLocally(
                  localModelId,
                  sampleRate,
                  tail,
                  options.signal,
                );
                return joinCommittedText(accumulated.committedText, tailText);
              }
              return await transcribeSamplesLocally(
                localModelId,
                sampleRate,
                samples,
                options.signal,
              );
            }
            const result = await transcribeVoiceWav(input.prepared, wav, options.signal);
            return result.text;
          } catch (error) {
            throw toTranscribeError(error);
          }
        },
      };
    },
  };

  return {
    recorder,
    transcriber,
    requestPermission,
    cancelRecording: async () => {
      permissionGeneration += 1;
      cleanupCapture();
      // Retains and awaits the drain even if this call's own `cleanupCapture`
      // found `scheduler` already null (e.g. a second release in the same
      // cancel): the voice session is only released once inference has
      // actually stopped, never while a cancelled pass is still in flight.
      await schedulerDrain;
    },
    deleteRecording: (uri) => {
      recordings.delete(uri);
      accumulatedAtStopByUri.delete(uri);
      if (recordingUri === uri) recordingUri = null;
    },
  };
}
