/* eslint-disable unicorn/prefer-add-event-listener, unicorn/require-post-message-target-origin -- AudioWorklet MessagePort APIs are not Window messaging APIs. */
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import type { VoiceRecorder, VoiceTranscriber } from "@t3tools/client-runtime/voice-input";

import workletUrl from "./pcmWorklet.ts?worker&url";
import { encodeMonoPcmWav } from "./pcmWav";
import { transcribeVoiceWav } from "./voiceTranscriptionAdapter";

const MAX_RECORDING_SECONDS = 5 * 60;

type StopWaiter = { readonly resolve: () => void; readonly reject: (error: Error) => void };

export function createBrowserVoiceInputPlatform(input: {
  readonly prepared: PreparedConnection;
  readonly getMicrophoneId: () => string | undefined;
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
      if (recordingUri) URL.revokeObjectURL(recordingUri);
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
          const wavBuffer = wav.buffer.slice(
            wav.byteOffset,
            wav.byteOffset + wav.byteLength,
          ) as ArrayBuffer;
          recordingUri = URL.createObjectURL(new Blob([wavBuffer], { type: "audio/wav" }));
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
      return {
        locale: "en-US",
        transcribe: async (uri, options) => {
          const response = await fetch(uri, { signal: options.signal });
          const wav = new Uint8Array(await response.arrayBuffer());
          const result = await transcribeVoiceWav(input.prepared, wav, options.signal);
          return result.text;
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
      URL.revokeObjectURL(uri);
      if (recordingUri === uri) recordingUri = null;
    },
  };
}
