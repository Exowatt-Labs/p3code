import { afterEach, expect, it, vi } from "vite-plus/test";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { VoiceTranscriptionHttpError } from "@t3tools/client-runtime/state/exowatt-voice-transcription";

import { createBrowserVoiceInputPlatform } from "./browserVoiceInput";
import { localModelStatusStore } from "./local/localModelStatusStore";
import { localTranscriptionClient } from "./local/localTranscriptionClient";
import { setVoiceTranscriptionHttpForTests } from "./voiceTranscriptionAdapter";

const prepared = { httpBaseUrl: "https://environment.test" } as PreparedConnection;

let activePort: {
  onmessage: ((event: MessageEvent<Float32Array | "stopped" | "limit">) => void) | null;
  postMessage: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
};

function installAudioMocks() {
  activePort = {
    onmessage: null,
    postMessage: vi.fn((message: string) => {
      if (message === "stop") activePort.onmessage?.({ data: "stopped" } as MessageEvent);
    }),
    close: vi.fn(),
  };
  const track = { stop: vi.fn(), addEventListener: vi.fn() };
  vi.stubGlobal("navigator", {
    mediaDevices: { getUserMedia: vi.fn(async () => ({ getTracks: () => [track] })) },
  });
  vi.stubGlobal(
    "AudioContext",
    class {
      audioWorklet = { addModule: async () => undefined };
      destination = {};
      createMediaStreamSource() {
        return { connect: () => undefined };
      }
      resume = async () => undefined;
      close = async () => undefined;
    },
  );
  vi.stubGlobal(
    "AudioWorkletNode",
    class {
      port = activePort;
      onprocessorerror: (() => void) | null = null;
      connect() {}
      disconnect() {}
    },
  );
  return track;
}

afterEach(() => {
  setVoiceTranscriptionHttpForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("captures PCM and sends a real mono WAV to the transcription boundary", async () => {
  installAudioMocks();
  let submitted: Uint8Array | undefined;
  setVoiceTranscriptionHttpForTests(async (_prepared, wav) => {
    submitted = wav;
    return { text: "hello" };
  });
  const platform = createBrowserVoiceInputPlatform({
    prepared,
    getMicrophoneId: () => undefined,
    getVoiceTranscriptionEngine: () => "cloud",
    getLocalVoiceModelId: () => "moonshine-base",
    onLevel: () => undefined,
    onDurationLimit: () => undefined,
    onError: vi.fn(),
  });

  const permission = await platform.requestPermission();
  expect(permission.granted).toBe(true);
  const transcriber = await platform.transcriber.prepare({ signal: new AbortController().signal });
  await platform.recorder.prepareToRecordAsync();
  platform.recorder.record({ forDuration: 300 });
  activePort.onmessage?.({ data: new Float32Array([-1, 0, 1]) } as MessageEvent);
  await platform.recorder.stop();

  const result = await transcriber.transcribe(platform.recorder.uri!, {
    signal: new AbortController().signal,
  });
  expect(result).toBe("hello");
  expect(new TextDecoder().decode(submitted?.subarray(0, 4))).toBe("RIFF");
  expect(new TextDecoder().decode(submitted?.subarray(8, 12))).toBe("WAVE");
  expect(new DataView(submitted!.buffer).getUint16(22, true)).toBe(1);
  expect(new DataView(submitted!.buffer).getUint16(34, true)).toBe(16);
});

it("surfaces the server's response text as the transcribe error's message", async () => {
  installAudioMocks();
  setVoiceTranscriptionHttpForTests(async () => {
    throw new VoiceTranscriptionHttpError({
      status: 503,
      message: "Cloud dictation is unavailable: the LLM gateway is currently rejecting audio.",
    });
  });
  const platform = createBrowserVoiceInputPlatform({
    prepared,
    getMicrophoneId: () => undefined,
    getVoiceTranscriptionEngine: () => "cloud",
    getLocalVoiceModelId: () => "moonshine-base",
    onLevel: () => undefined,
    onDurationLimit: () => undefined,
    onError: vi.fn(),
  });

  await platform.requestPermission();
  await platform.transcriber.prepare({ signal: new AbortController().signal });
  await platform.recorder.prepareToRecordAsync();
  platform.recorder.record({ forDuration: 300 });
  activePort.onmessage?.({ data: new Float32Array([-1, 0, 1]) } as MessageEvent);
  await platform.recorder.stop();

  const transcriber = await platform.transcriber.prepare({ signal: new AbortController().signal });
  const attempt = transcriber.transcribe(platform.recorder.uri!, {
    signal: new AbortController().signal,
  });
  await expect(attempt).rejects.toMatchObject({
    message: "Cloud dictation is unavailable: the LLM gateway is currently rejecting audio.",
    code: "voice-transcription-http",
  });
});

it("stops a microphone stream that resolves after capture was cancelled", async () => {
  const track = { stop: vi.fn(), addEventListener: vi.fn() };
  let resolvePermission!: (stream: MediaStream) => void;
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: vi.fn(
        () =>
          new Promise<MediaStream>((resolve) => {
            resolvePermission = resolve;
          }),
      ),
    },
  });
  const platform = createBrowserVoiceInputPlatform({
    prepared,
    getMicrophoneId: () => undefined,
    getVoiceTranscriptionEngine: () => "cloud",
    getLocalVoiceModelId: () => "moonshine-base",
    onLevel: () => undefined,
    onDurationLimit: () => undefined,
    onError: vi.fn(),
  });

  const pending = platform.requestPermission();
  platform.cancelRecording();
  resolvePermission({ getTracks: () => [track] } as unknown as MediaStream);

  await expect(pending).resolves.toEqual({ granted: false, canAskAgain: true });
  expect(track.stop).toHaveBeenCalledOnce();
});

it("refreshes an unknown local model status at recording start, then uses the local transcriber once cached", async () => {
  // Finding 1: after a restart the status store is "unknown" until Settings is
  // opened, which must not silently fall back to cloud forever.
  const modelId = "whisper-large-v3-turbo";
  expect(localModelStatusStore.getSnapshot(modelId)).toEqual({ kind: "unknown" });
  // Simulate a model that finished downloading and was marked ready in an
  // earlier session; this test only cares that an "unknown" store catches up.
  vi.spyOn(localTranscriptionClient, "download").mockResolvedValue({ sizeBytes: 161_061_273 });
  await localModelStatusStore.download(modelId);
  localModelStatusStore["statuses"].delete(modelId);

  const statusSpy = vi
    .spyOn(localTranscriptionClient, "status")
    .mockResolvedValue({ cached: true, sizeBytes: 161_061_273 });
  const transcribeSpy = vi
    .spyOn(localTranscriptionClient, "transcribe")
    .mockResolvedValue("local result");

  installAudioMocks();
  const platform = createBrowserVoiceInputPlatform({
    prepared,
    getMicrophoneId: () => undefined,
    getVoiceTranscriptionEngine: () => "local",
    getLocalVoiceModelId: () => modelId,
    onLevel: () => undefined,
    onDurationLimit: () => undefined,
    onError: vi.fn(),
  });

  const transcriber = await platform.transcriber.prepare({ signal: new AbortController().signal });
  expect(statusSpy).toHaveBeenCalledWith(modelId);
  expect(localModelStatusStore.getSnapshot(modelId)).toEqual({
    kind: "ready",
    sizeBytes: 161_061_273,
  });

  await platform.recorder.prepareToRecordAsync();
  platform.recorder.record({ forDuration: 300 });
  activePort.onmessage?.({ data: new Float32Array([-1, 0, 1]) } as MessageEvent);
  await platform.recorder.stop();

  const result = await transcriber.transcribe(platform.recorder.uri!, {
    signal: new AbortController().signal,
  });
  expect(result).toBe("local result");
  expect(transcribeSpy).toHaveBeenCalled();
});

it("reports denied microphone permission without starting capture", async () => {
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: vi.fn(async () => {
        throw new DOMException("blocked", "NotAllowedError");
      }),
    },
  });
  const platform = createBrowserVoiceInputPlatform({
    prepared,
    getMicrophoneId: () => undefined,
    getVoiceTranscriptionEngine: () => "cloud",
    getLocalVoiceModelId: () => "moonshine-base",
    onLevel: () => undefined,
    onDurationLimit: () => undefined,
    onError: vi.fn(),
  });
  await expect(platform.requestPermission()).resolves.toEqual({
    granted: false,
    canAskAgain: false,
  });
});
