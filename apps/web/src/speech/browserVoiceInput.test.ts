import { afterEach, expect, it, vi } from "vite-plus/test";
import type { ExowattPhononBridge } from "@t3tools/contracts";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { VoiceTranscriptionHttpError } from "@t3tools/client-runtime/state/exowatt-voice-transcription";

import { createBrowserVoiceInputPlatform } from "./browserVoiceInput";
import { localModelStatusStore } from "./local/localModelStatusStore";
import { localTranscriptionClient } from "./local/localTranscriptionClient";
import { resetPhononAvailabilityForTests } from "./local/phononTranscription";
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
  void platform.cancelRecording();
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

it("drives Phonon-2's live preview and final pass through the desktop helper, not the worker", async () => {
  const modelId = "phonon-2";
  resetPhononAvailabilityForTests();
  const phononTranscribe = vi
    .fn<ExowattPhononBridge["transcribe"]>()
    .mockResolvedValueOnce({ text: "the purple", ms: 40 })
    .mockResolvedValueOnce({ text: "the purple hedgehog", ms: 45 })
    .mockResolvedValueOnce({ text: "the purple hedgehog sings", ms: 60 });
  const bridge: ExowattPhononBridge = {
    isAvailable: () => true,
    getStatus: async () => ({ state: "ready", sizeBytes: 1 }),
    download: async () => ({ state: "ready", sizeBytes: 1 }),
    cancelDownload: async () => ({ state: "ready", sizeBytes: 1 }),
    deleteModel: async () => ({ state: "not-downloaded", totalBytes: 1 }),
    transcribe: phononTranscribe,
  };
  vi.stubGlobal("window", { desktopBridge: { exowattPhonon: bridge } });
  const workerTranscribe = vi.spyOn(localTranscriptionClient, "transcribe");
  localModelStatusStore["statuses"].delete(modelId);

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

    const session = await platform.transcriber.prepare({ signal: new AbortController().signal });
    await platform.recorder.prepareToRecordAsync();
    platform.recorder.record({ forDuration: 300 });

    const loud = new Float32Array(16_000);
    for (let index = 0; index < loud.length; index++) loud[index] = index % 2 === 0 ? 0.5 : -0.5;
    activePort.onmessage?.({ data: loud } as MessageEvent);
    await vi.advanceTimersByTimeAsync(1_000);
    activePort.onmessage?.({ data: loud } as MessageEvent);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(partials).toEqual(["the purple", "the purple hedgehog"]);
    // Each pass sends the whole (sub-window) recording so far as 16 kHz PCM.
    expect(phononTranscribe.mock.calls.map(([pcm]) => pcm.length)).toEqual([16_000, 32_000]);

    await platform.recorder.stop();
    const uri = platform.recorder.uri;
    expect(uri).not.toBeNull();
    await expect(session.transcribe(uri!, { signal: new AbortController().signal })).resolves.toBe(
      "the purple hedgehog sings",
    );
    expect(phononTranscribe).toHaveBeenCalledTimes(3);
    expect(workerTranscribe).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    resetPhononAvailabilityForTests();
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

function loudChunk(length: number): Float32Array {
  const chunk = new Float32Array(length);
  for (let index = 0; index < length; index++) chunk[index] = index % 2 === 0 ? 0.5 : -0.5;
  return chunk;
}

function loudThenQuietChunk(length: number, quietTailLength: number): Float32Array {
  const chunk = loudChunk(length);
  chunk.fill(0, length - quietTailLength);
  return chunk;
}

function silentChunk(length: number): Float32Array {
  return new Float32Array(length);
}

/** A chunk at a fixed RMS, quiet but above the silence gate - e.g. a short final word spoken softly after a long pause. */
function chunkAtRms(length: number, amplitude: number): Float32Array {
  const chunk = new Float32Array(length);
  for (let index = 0; index < length; index++)
    chunk[index] = index % 2 === 0 ? amplitude : -amplitude;
  return chunk;
}

it("ignores a stale scheduler's late partial once a second recording has started", async () => {
  // A prior scheduler left running (abandoned, never `.stop()`ed) still has
  // `stopped: false`; only the platform's own active-instance check catches this.
  const modelId = "moonshine-base";
  vi.spyOn(localTranscriptionClient, "download").mockResolvedValue({ sizeBytes: 1 });
  await localModelStatusStore.download(modelId);
  localModelStatusStore["statuses"].delete(modelId);
  vi.restoreAllMocks();
  vi.spyOn(localTranscriptionClient, "status").mockResolvedValue({ cached: true, sizeBytes: 1 });
  const { promise: firstPassPromise, resolve: resolveFirstPass } = Promise.withResolvers<string>();
  vi.spyOn(localTranscriptionClient, "transcribe")
    .mockImplementationOnce(() => firstPassPromise)
    .mockResolvedValue("second recording's own partial");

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
    activePort.onmessage?.({ data: loudChunk(16_000) } as MessageEvent);
    await vi.advanceTimersByTimeAsync(1_000); // dispatches the first recording's pass; left pending

    // A second recording starts without the first scheduler ever being
    // stopped (the abandoned-recording case).
    await platform.transcriber.prepare({ signal: new AbortController().signal });
    await platform.recorder.prepareToRecordAsync();
    platform.recorder.record({ forDuration: 300 });
    activePort.onmessage?.({ data: loudChunk(16_000) } as MessageEvent);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(partials).toEqual(["second recording's own partial"]);

    // The first recording's pass finally resolves, late; it must not surface.
    resolveFirstPass("first recording's stale partial");
    await vi.advanceTimersByTimeAsync(0);
    expect(partials).toEqual(["second recording's own partial"]);
  } finally {
    vi.useRealTimers();
  }
});

it("ignores a late partial from a stale scheduler even when the scheduler's own stopped-guard fails", async () => {
  // The companion test above stops via the real `.stop()`, which already
  // short-circuits its own late result - never exercising the platform's
  // own `scheduler !== instance` guard. This scheduler's `stop()` is a
  // no-op, so only that platform guard can drop the late partial.
  const modelId = "moonshine-base";
  vi.spyOn(localTranscriptionClient, "download").mockResolvedValue({ sizeBytes: 1 });
  await localModelStatusStore.download(modelId);
  localModelStatusStore["statuses"].delete(modelId);
  vi.restoreAllMocks();
  vi.spyOn(localTranscriptionClient, "status").mockResolvedValue({ cached: true, sizeBytes: 1 });

  installAudioMocks();
  const partials: Array<string | null> = [];
  vi.useFakeTimers();
  try {
    let instanceCount = 0;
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
      createPartialTranscriptionScheduler: (_deps, options) => {
        const ownInstanceNumber = ++instanceCount;
        return {
          start: () => {
            // Fires well after a second recording would have started, no
            // matter what `stop()` is told - simulating a scheduler whose
            // own stopped-guard was removed or never applied in time.
            setTimeout(
              () => options.onPartial(`late partial from scheduler ${ownInstanceNumber}`),
              1_000,
            );
          },
          push: () => undefined,
          stop: async () => undefined,
          getAccumulated: () => ({ committedText: "", committedOffsetSamples: 0 }),
        };
      },
    });

    await platform.transcriber.prepare({ signal: new AbortController().signal });
    await platform.recorder.prepareToRecordAsync();
    platform.recorder.record({ forDuration: 300 });

    // A second recording starts well before the first scheduler's late
    // partial fires, without ever calling the first scheduler's own stop().
    await vi.advanceTimersByTimeAsync(100);
    await platform.transcriber.prepare({ signal: new AbortController().signal });
    await platform.recorder.prepareToRecordAsync();
    platform.recorder.record({ forDuration: 300 });

    // Exactly the first scheduler's due time (t=1000, started at t=0), but
    // short of the second's (t=1100, started at t=100): only the stale one
    // fires, and the platform's guard alone must drop it.
    await vi.advanceTimersByTimeAsync(900);
    expect(partials).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it("always does one full-audio final pass for a recording at or under the model's practical window, even with a committed live-preview prefix", async () => {
  // Finding 2 / design rule: the final transcript is always a single
  // full-audio pass for a short recording; prefix+tail composition is
  // reserved for recordings longer than the model's practical window
  // (moonshine-base's `streamingWindowSeconds` is 20s).
  const modelId = "moonshine-base";
  vi.spyOn(localTranscriptionClient, "download").mockResolvedValue({ sizeBytes: 1 });
  await localModelStatusStore.download(modelId);
  localModelStatusStore["statuses"].delete(modelId);
  vi.restoreAllMocks();
  vi.spyOn(localTranscriptionClient, "status").mockResolvedValue({ cached: true, sizeBytes: 1 });
  const transcribeSpy = vi
    .spyOn(localTranscriptionClient, "transcribe")
    .mockImplementation(async (_modelId, _sampleRate, samples) => `len:${samples.length}`);

  installAudioMocks();
  vi.useFakeTimers();
  try {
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

    const transcriber = await platform.transcriber.prepare({
      signal: new AbortController().signal,
    });
    await platform.recorder.prepareToRecordAsync();
    platform.recorder.record({ forDuration: 300 });

    // A pass that trails into its own brief pause (so it can commit), then a
    // real pause that commits it, all well within the 20s window.
    activePort.onmessage?.({ data: loudThenQuietChunk(16_000, 4_000) } as MessageEvent);
    await vi.advanceTimersByTimeAsync(1_000);
    activePort.onmessage?.({ data: silentChunk(16_000) } as MessageEvent);
    await vi.advanceTimersByTimeAsync(1_000);

    await platform.recorder.stop();
    const result = await transcriber.transcribe(platform.recorder.uri!, {
      signal: new AbortController().signal,
    });

    // One full pass over everything pushed (32,000 samples), not a join of
    // the committed prefix with a separate tail-only pass.
    expect(result).toBe("len:32000");
    expect(transcribeSpy).toHaveBeenCalledTimes(2); // the one live-preview pass, then the final pass
  } finally {
    vi.useRealTimers();
  }
});

it("skips the tail pass and returns just the committed text when a long recording's tail is silent", async () => {
  // Finding 2: for a recording longer than the practical window, if the
  // audio after the committed prefix never resumed (tail RMS under the
  // silence gate), the final pass should not re-transcribe silence.
  const modelId = "moonshine-base";
  vi.spyOn(localTranscriptionClient, "download").mockResolvedValue({ sizeBytes: 1 });
  await localModelStatusStore.download(modelId);
  localModelStatusStore["statuses"].delete(modelId);
  vi.restoreAllMocks();
  vi.spyOn(localTranscriptionClient, "status").mockResolvedValue({ cached: true, sizeBytes: 1 });
  const transcribeSpy = vi
    .spyOn(localTranscriptionClient, "transcribe")
    .mockResolvedValueOnce("the purple hedgehog");

  installAudioMocks();
  vi.useFakeTimers();
  try {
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

    const transcriber = await platform.transcriber.prepare({
      signal: new AbortController().signal,
    });
    await platform.recorder.prepareToRecordAsync();
    platform.recorder.record({ forDuration: 300 });

    activePort.onmessage?.({ data: loudThenQuietChunk(16_000, 4_000) } as MessageEvent);
    await vi.advanceTimersByTimeAsync(1_000);
    activePort.onmessage?.({ data: silentChunk(16_000) } as MessageEvent);
    await vi.advanceTimersByTimeAsync(1_000);
    // Silence for the rest of the recording, well past the 20s window.
    activePort.onmessage?.({ data: silentChunk(300_000) } as MessageEvent);
    await vi.advanceTimersByTimeAsync(19_000);

    await platform.recorder.stop();
    const result = await transcriber.transcribe(platform.recorder.uri!, {
      signal: new AbortController().signal,
    });

    expect(result).toBe("the purple hedgehog");
    // Only the one live-preview pass ran; no tail pass re-transcribed silence.
    expect(transcribeSpy).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("joins the committed prefix with a transcribed tail for a long recording that resumed speaking", async () => {
  // Finding 9: prefix+tail composition, exercised end to end for a
  // recording longer than the practical window.
  const modelId = "moonshine-base";
  vi.spyOn(localTranscriptionClient, "download").mockResolvedValue({ sizeBytes: 1 });
  await localModelStatusStore.download(modelId);
  localModelStatusStore["statuses"].delete(modelId);
  vi.restoreAllMocks();
  vi.spyOn(localTranscriptionClient, "status").mockResolvedValue({ cached: true, sizeBytes: 1 });
  const transcribeSpy = vi
    .spyOn(localTranscriptionClient, "transcribe")
    .mockResolvedValueOnce("the purple hedgehog")
    .mockResolvedValueOnce("ordered forty seven umbrellas");

  installAudioMocks();
  vi.useFakeTimers();
  try {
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

    const transcriber = await platform.transcriber.prepare({
      signal: new AbortController().signal,
    });
    await platform.recorder.prepareToRecordAsync();
    platform.recorder.record({ forDuration: 300 });

    activePort.onmessage?.({ data: loudThenQuietChunk(16_000, 4_000) } as MessageEvent);
    await vi.advanceTimersByTimeAsync(1_000);
    activePort.onmessage?.({ data: silentChunk(16_000) } as MessageEvent);
    await vi.advanceTimersByTimeAsync(1_000);
    // Quiet for the rest of the recording (so the live preview takes no
    // further passes), then speech resumes right at the very end, crossing
    // well past the 20s window in total; stop before another scheduler tick
    // can see the final loud chunk, so only the real final pass transcribes it.
    activePort.onmessage?.({ data: silentChunk(292_000) } as MessageEvent);
    await vi.advanceTimersByTimeAsync(18_000);
    activePort.onmessage?.({ data: loudChunk(16_000) } as MessageEvent);

    await platform.recorder.stop();
    const result = await transcriber.transcribe(platform.recorder.uri!, {
      signal: new AbortController().signal,
    });

    // Single space at the boundary, no duplicated word, and the prefix comes first.
    expect(result).toBe("the purple hedgehog ordered forty seven umbrellas");
    expect(transcribeSpy).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("cancelRecording() waits for the scheduler's own in-flight pass to settle before resolving", async () => {
  // Re-review finding: cancelling during a partial pass used to discard the
  // scheduler reference with a fire-and-forget stop(), so the voice session
  // could release and a second recording could start inference while the
  // cancelled recording's own pass was still running on the shared worker.
  const modelId = "moonshine-base";
  vi.spyOn(localTranscriptionClient, "download").mockResolvedValue({ sizeBytes: 1 });
  await localModelStatusStore.download(modelId);
  localModelStatusStore["statuses"].delete(modelId);
  vi.restoreAllMocks();
  vi.spyOn(localTranscriptionClient, "status").mockResolvedValue({ cached: true, sizeBytes: 1 });
  const { promise: pendingPass, resolve: resolvePendingPass } = Promise.withResolvers<string>();
  vi.spyOn(localTranscriptionClient, "transcribe").mockImplementation(() => pendingPass);

  installAudioMocks();
  vi.useFakeTimers();
  try {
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

    await platform.transcriber.prepare({ signal: new AbortController().signal });
    await platform.recorder.prepareToRecordAsync();
    platform.recorder.record({ forDuration: 300 });
    activePort.onmessage?.({ data: loudChunk(16_000) } as MessageEvent);
    await vi.advanceTimersByTimeAsync(1_000); // dispatches a pass; left pending

    let settled = false;
    const cancelling = platform.cancelRecording().then(() => {
      settled = true;
    });

    // However much (fake) time passes, cancelling must stay pending: nothing
    // but the pending pass itself settling may let it resolve.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toBe(false);

    resolvePendingPass("stale, must never overlap the next recording's inference");
    await cancelling;
    expect(settled).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("transcribes a short, quiet final word after a long silent tail instead of dropping it", async () => {
  // Finding 1 (re-review): the tail-silence skip used to gate on the tail's
  // *mean* RMS, diluted by a long silence even when one short final word in
  // it is clearly speech. A quiet word (RMS ~0.03, above the 0.01 gate) after
  // a long pause must still be transcribed, not dropped as if-all-silence.
  const modelId = "moonshine-base";
  vi.spyOn(localTranscriptionClient, "download").mockResolvedValue({ sizeBytes: 1 });
  await localModelStatusStore.download(modelId);
  localModelStatusStore["statuses"].delete(modelId);
  vi.restoreAllMocks();
  vi.spyOn(localTranscriptionClient, "status").mockResolvedValue({ cached: true, sizeBytes: 1 });
  const transcribeSpy = vi
    .spyOn(localTranscriptionClient, "transcribe")
    .mockResolvedValueOnce("the purple hedgehog")
    .mockResolvedValueOnce("friday");

  installAudioMocks();
  vi.useFakeTimers();
  try {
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

    const transcriber = await platform.transcriber.prepare({
      signal: new AbortController().signal,
    });
    await platform.recorder.prepareToRecordAsync();
    platform.recorder.record({ forDuration: 300 });

    activePort.onmessage?.({ data: loudThenQuietChunk(16_000, 4_000) } as MessageEvent);
    await vi.advanceTimersByTimeAsync(1_000);
    activePort.onmessage?.({ data: silentChunk(16_000) } as MessageEvent);
    await vi.advanceTimersByTimeAsync(1_000);
    // ~19s of silence, well past the 20s window once combined with the first
    // 2s, then one quiet second-long word right before stopping.
    activePort.onmessage?.({ data: silentChunk(304_000) } as MessageEvent);
    await vi.advanceTimersByTimeAsync(19_000);
    activePort.onmessage?.({ data: chunkAtRms(16_000, 0.03) } as MessageEvent);

    await platform.recorder.stop();
    const result = await transcriber.transcribe(platform.recorder.uri!, {
      signal: new AbortController().signal,
    });

    expect(result).toBe("the purple hedgehog friday");
    expect(transcribeSpy).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
