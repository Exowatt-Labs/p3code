import { afterEach, expect, it, vi } from "vite-plus/test";
import { VoiceTranscriptionError } from "@t3tools/client-runtime/voice-input";
import { localTranscriptionClient } from "./localTranscriptionClient";
import { transcribeWavLocally } from "./localVoiceTranscriber";
import { resetPhononAvailabilityForTests } from "./phononTranscription";
import { encodeMonoPcmWav } from "../pcmWav";

const wav = encodeMonoPcmWav([new Float32Array([0, 0.5, -0.5])], 16_000);

afterEach(() => {
  vi.restoreAllMocks();
});

it("decodes the WAV and hands 16 kHz Float32 samples to the worker client", async () => {
  const transcribe = vi
    .spyOn(localTranscriptionClient, "transcribe")
    .mockResolvedValue("hello there");

  const text = await transcribeWavLocally("moonshine-base", wav, new AbortController().signal);

  expect(text).toBe("hello there");
  expect(transcribe).toHaveBeenCalledTimes(1);
  const [modelId, sampleRate, samples] = transcribe.mock.calls[0]!;
  expect(modelId).toBe("moonshine-base");
  expect(sampleRate).toBe(16_000);
  expect(samples).toBeInstanceOf(Float32Array);
  expect(samples.length).toBe(3);
});

it("throws cancelled without calling the worker when already aborted", async () => {
  const transcribe = vi.spyOn(localTranscriptionClient, "transcribe");
  const controller = new AbortController();
  controller.abort();

  await expect(
    transcribeWavLocally("moonshine-base", wav, controller.signal),
  ).rejects.toMatchObject({ code: "cancelled" });
  expect(transcribe).not.toHaveBeenCalled();
});

it("discards a successful transcript and throws cancelled if aborted while the worker was running", async () => {
  const controller = new AbortController();
  vi.spyOn(localTranscriptionClient, "transcribe").mockImplementation(async () => {
    controller.abort();
    return "late result";
  });

  await expect(
    transcribeWavLocally("moonshine-base", wav, controller.signal),
  ).rejects.toMatchObject({ code: "cancelled" });
});

it("wraps a worker failure as a transcription-failed VoiceTranscriptionError", async () => {
  vi.spyOn(localTranscriptionClient, "transcribe").mockRejectedValue(new Error("worker crashed"));

  await expect(
    transcribeWavLocally("moonshine-base", wav, new AbortController().signal),
  ).rejects.toMatchObject({
    code: "transcription-failed",
    message: expect.stringContaining("Local transcription failed"),
  });
});

it("passes a VoiceTranscriptionError from the worker straight through", async () => {
  const original = new VoiceTranscriptionError("unavailable", "No GPU or WASM backend available.");
  vi.spyOn(localTranscriptionClient, "transcribe").mockRejectedValue(original);

  await expect(
    transcribeWavLocally("moonshine-base", wav, new AbortController().signal),
  ).rejects.toBe(original);
});

it("rejects audio that cannot be decoded as a 16-bit mono WAV", async () => {
  const transcribe = vi.spyOn(localTranscriptionClient, "transcribe");

  await expect(
    transcribeWavLocally("moonshine-base", new Uint8Array([1, 2, 3]), new AbortController().signal),
  ).rejects.toMatchObject({ code: "transcription-failed" });
  expect(transcribe).not.toHaveBeenCalled();
});

it("sends Phonon-2 recordings to the desktop bridge instead of the worker", async () => {
  const worker = vi.spyOn(localTranscriptionClient, "transcribe");
  const bridgeTranscribe = vi.fn(async (_pcm: Float32Array) => ({
    text: "from the neural engine",
    ms: 30,
  }));
  vi.stubGlobal("window", {
    desktopBridge: {
      exowattPhonon: { isAvailable: () => true, transcribe: bridgeTranscribe },
    },
  });
  resetPhononAvailabilityForTests();
  try {
    const text = await transcribeWavLocally("phonon-2", wav, new AbortController().signal);

    expect(text).toBe("from the neural engine");
    expect(worker).not.toHaveBeenCalled();
    expect(bridgeTranscribe.mock.calls[0]![0]).toHaveLength(3);
  } finally {
    vi.unstubAllGlobals();
    resetPhononAvailabilityForTests();
  }
});
