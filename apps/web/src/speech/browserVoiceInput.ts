/* eslint-disable unicorn/require-post-message-target-origin -- AudioWorklet MessagePort APIs are not Window messaging APIs. */
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { VoiceTranscriptionHttpError } from "@t3tools/client-runtime/state/exowatt-voice-transcription";
import type { VoiceRecorder, VoiceTranscriber } from "@t3tools/client-runtime/voice-input";
import type {
  ExowattLocalVoiceModel,
  ExowattVoiceTranscriptionEngine,
} from "@t3tools/contracts/settings";

import workletUrl from "./pcmWorklet.ts?worker&url";
import { isLocalVoiceModelReady, localModelStatusStore } from "./local/localModelStatusStore";
import { transcribeWavLocally } from "./local/localVoiceTranscriber";
import { encodeMonoPcmWav } from "./pcmWav";
import { transcribeVoiceWav } from "./voiceTranscriptionAdapter";

/** Marks an Error's message as the server's own text, safe to show the user as-is. */
const VOICE_TRANSCRIPTION_HTTP_CODE = "voice-transcription-http";

const toTranscribeError = (error: unknown): Error => {
  if (error instanceof VoiceTranscriptionHttpError) {
    return Object.assign(new Error(error.message), { code: VOICE_TRANSCRIPTION_HTTP_CODE });
  }
  return error instanceof Error ? error : new Error(String(error));
};

const MAX_RECORDING_SECONDS = 5 * 60;

type StopWaiter = { readonly resolve: () => void; readonly reject: (error: Error) => void };

export function createBrowserVoiceInputPlatform(input: {
  readonly prepared: PreparedConnection;
  readonly getMicrophoneId: () => string | undefined;
  readonly getVoiceTranscriptionEngine: () => ExowattVoiceTranscriptionEngine;
  readonly getLocalVoiceModelId: () => ExowattLocalVoiceModel;
  readonly onLevel: (level: number) => void;
  readonly onDurationLimit: () => void;
  readonly onError: (message: string) => void;
}): {
  readonly recorder: VoiceRecorder;
  readonly transcriber: VoiceTranscriber;
  readonly requestPermission: () => Promise<{
    readonly granted: boolean;
    readonly canAskAgain: boolean;
  }>;
  readonly cancelRecording: () => void;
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
      if (recordingUri) recordings.delete(recordingUri);
      recordingUri = null;
      chunks = [];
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
        if (chunks.length > 0) {
          const wav = encodeMonoPcmWav(chunks, 16_000);
          recordingUri = `memory:voice-recording-${++recordingSequence}`;
          recordings.set(recordingUri, wav);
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
      return {
        locale: "en-US",
        transcribe: async (uri, options) => {
          const wav = recordings.get(uri);
          if (!wav) throw new Error("Voice recording is no longer available.");
          try {
            if (useLocal) return await transcribeWavLocally(localModelId, wav, options.signal);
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
    cancelRecording: () => {
      permissionGeneration += 1;
      cleanupCapture();
    },
    deleteRecording: (uri) => {
      recordings.delete(uri);
      if (recordingUri === uri) recordingUri = null;
    },
  };
}
