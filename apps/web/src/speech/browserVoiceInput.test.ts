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
    getVoiceLivePreviewEnabled: () => true,
    onLevel: () => undefined,
    onPartial: () => undefined,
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
    getVoiceLivePreviewEnabled: () => true,
    onLevel: () => undefined,
    onPartial: () => undefined,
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
    getVoiceLivePreviewEnabled: () => true,
    onLevel: () => undefined,
    onPartial: () => undefined,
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
    getVoiceLivePreviewEnabled: () => true,
    onLevel: () => undefined,
    onPartial: () => undefined,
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

it("awaits an in-flight status check from an eager refresh before deciding to use cloud", async () => {
  // Finding 2: `useEnvironmentSpeechInput`'s mount effect starts a
  // fire-and-forget `refresh()` that sets "checking"; `prepare()` must await
  // that same in-flight check (not just an "unknown" status) before deciding
  // `useLocal`, or a recording started mid-check always commits to cloud.
  const modelId = "whisper-large-v3-turbo";
  // Force this shared singleton back to a clean "unknown" state regardless
  // of what earlier tests in this file left it at, then download for real
  // (through the store, so the completion marker lands in its own in-memory
  // fallback map; there is no real `localStorage` in this unit-test environment).
  localModelStatusStore["statuses"].delete(modelId);
  vi.spyOn(localTranscriptionClient, "download").mockResolvedValue({
    sizeBytes: 500,
    backendVariant: "variant-x",
  });
  await localModelStatusStore.download(modelId);
  // Simulate a reload: the in-memory status is gone, only the persisted
  // completion marker (written above) survives.
  localModelStatusStore["statuses"].delete(modelId);
  vi.restoreAllMocks();
  const { promise: statusPromise, resolve: resolveStatus } = Promise.withResolvers<{
    cached: boolean;
    sizeBytes: number;
    backendVariant: string;
  }>();
  vi.spyOn(localTranscriptionClient, "status").mockImplementation(() => statusPromise);
  const transcribeSpy = vi
    .spyOn(localTranscriptionClient, "transcribe")
    .mockResolvedValue("local eager result");

  // The eager refresh from the hook's mount effect: fire-and-forget, same as
  // production code (`void localModelStatusStore.refresh(...)`).
  const eagerRefresh = localModelStatusStore.refresh(modelId);
  expect(localModelStatusStore.getSnapshot(modelId)).toEqual({ kind: "checking" });

  installAudioMocks();
  const platform = createBrowserVoiceInputPlatform({
    prepared,
    getMicrophoneId: () => undefined,
    getVoiceTranscriptionEngine: () => "local",
    getLocalVoiceModelId: () => modelId,
    getVoiceLivePreviewEnabled: () => true,
    onLevel: () => undefined,
    onPartial: () => undefined,
    onDurationLimit: () => undefined,
    onError: vi.fn(),
  });

  let prepareSettled = false;
  const preparePromise = platform.transcriber
    .prepare({ signal: new AbortController().signal })
    .then((transcriber) => {
      prepareSettled = true;
      return transcriber;
    });

  // Flush pending microtasks without advancing wall-clock time: `prepare()`
  // must still be waiting on the unresolved status check.
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(prepareSettled).toBe(false);

  resolveStatus({ cached: true, sizeBytes: 500, backendVariant: "variant-x" });
  await eagerRefresh;
  const transcriber = await preparePromise;
  expect(localModelStatusStore.getSnapshot(modelId)).toEqual({ kind: "ready", sizeBytes: 500 });

  await platform.recorder.prepareToRecordAsync();
  platform.recorder.record({ forDuration: 300 });
  activePort.onmessage?.({ data: new Float32Array([-1, 0, 1]) } as MessageEvent);
  await platform.recorder.stop();

  const result = await transcriber.transcribe(platform.recorder.uri!, {
    signal: new AbortController().signal,
  });
  expect(result).toBe("local eager result");
  expect(transcribeSpy).toHaveBeenCalled();
});

it("streams provisional partial text while recording local dictation, then stops before the final pass", async () => {
  const modelId = "moonshine-base";
  vi.spyOn(localTranscriptionClient, "download").mockResolvedValue({ sizeBytes: 1 });
  await localModelStatusStore.download(modelId);
  localModelStatusStore["statuses"].delete(modelId);
  vi.restoreAllMocks();
  vi.spyOn(localTranscriptionClient, "status").mockResolvedValue({ cached: true, sizeBytes: 1 });
  vi.spyOn(localTranscriptionClient, "transcribe")
    .mockResolvedValueOnce("the purple hedgehog")
    .mockResolvedValueOnce("final transcript");

  installAudioMocks();
  const partials: Array<string | null> = [];
  vi.useFakeTimers();
  try {
    const platform = createBrowserVoiceInputPlatform({
      prepared,
      getMicrophoneId: () => undefined,
      getVoiceTranscriptionEngine: () => "local",
      getLocalVoiceModelId: () => modelId,
      getVoiceLivePreviewEnabled: () => true,
      onLevel: () => undefined,
      onPartial: (text) => partials.push(text),
      onDurationLimit: () => undefined,
      onError: vi.fn(),
    });

    await platform.transcriber.prepare({ signal: new AbortController().signal });
    await platform.recorder.prepareToRecordAsync();
    platform.recorder.record({ forDuration: 300 });

    const loud = new Float32Array(16_000);
    for (let index = 0; index < loud.length; index++) loud[index] = index % 2 === 0 ? 0.5 : -0.5;
    activePort.onmessage?.({ data: loud } as MessageEvent);

    await vi.advanceTimersByTimeAsync(1_000);

    expect(partials).toEqual(["the purple hedgehog"]);

    await platform.recorder.stop();
    // `onPartial(null)` from cleanup clears the preview once recording ends.
    expect(partials.at(-1)).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("never starts the scheduler when live preview is disabled", async () => {
  const modelId = "moonshine-base";
  vi.spyOn(localTranscriptionClient, "download").mockResolvedValue({ sizeBytes: 1 });
  await localModelStatusStore.download(modelId);
  localModelStatusStore["statuses"].delete(modelId);
  vi.restoreAllMocks();
  vi.spyOn(localTranscriptionClient, "status").mockResolvedValue({ cached: true, sizeBytes: 1 });
  const transcribeSpy = vi.spyOn(localTranscriptionClient, "transcribe").mockResolvedValue("final");

  installAudioMocks();
  vi.useFakeTimers();
  try {
    const platform = createBrowserVoiceInputPlatform({
      prepared,
      getMicrophoneId: () => undefined,
      getVoiceTranscriptionEngine: () => "local",
      getLocalVoiceModelId: () => modelId,
      getVoiceLivePreviewEnabled: () => false,
      onLevel: () => undefined,
      onPartial: vi.fn(),
      onDurationLimit: () => undefined,
      onError: vi.fn(),
    });

    const transcriber = await platform.transcriber.prepare({
      signal: new AbortController().signal,
    });
    await platform.recorder.prepareToRecordAsync();
    platform.recorder.record({ forDuration: 300 });

    const loud = new Float32Array(16_000);
    for (let index = 0; index < loud.length; index++) loud[index] = index % 2 === 0 ? 0.5 : -0.5;
    activePort.onmessage?.({ data: loud } as MessageEvent);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(transcribeSpy).not.toHaveBeenCalled();

    await platform.recorder.stop();
    const result = await transcriber.transcribe(platform.recorder.uri!, {
      signal: new AbortController().signal,
    });
    expect(result).toBe("final");
    expect(transcribeSpy).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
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
    getVoiceLivePreviewEnabled: () => true,
    onLevel: () => undefined,
    onPartial: () => undefined,
    onDurationLimit: () => undefined,
    onError: vi.fn(),
  });
  await expect(platform.requestPermission()).resolves.toEqual({
    granted: false,
    canAskAgain: false,
  });
});
