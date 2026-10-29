import type { ExowattPhononBridge, ExowattPhononStatus } from "@t3tools/contracts";
import { VoiceTranscriptionError } from "@t3tools/client-runtime/voice-input";
import { describe, expect, it, vi } from "vite-plus/test";

import { LocalModelStatusStore, routeLocalTranscriptionClient } from "./localModelStatusStore";
import { LOCAL_VOICE_MODELS } from "./models";
import {
  createPhononTranscriptionClient,
  isPhononAvailable,
  PhononDownloadCancelledError,
  resetPhononAvailabilityForTests,
  resolveLocalVoiceModel,
  transcribePcmWithPhonon,
} from "./phononTranscription";
import type { AggregatedDownloadProgress } from "./progressAggregator";

/** A bridge whose `download()` and `getStatus()` walk through `statuses` in order. */
function fakeBridge(
  input: {
    readonly available?: boolean;
    readonly statuses?: readonly ExowattPhononStatus[];
    readonly transcribe?: ExowattPhononBridge["transcribe"];
  } = {},
) {
  resetPhononAvailabilityForTests();
  const statuses = [...(input.statuses ?? [{ state: "not-downloaded", totalBytes: 100 }])];
  const next = async () => (statuses.length > 1 ? statuses.shift()! : statuses[0]!);
  const bridge = {
    isAvailable: vi.fn(() => input.available ?? true),
    getStatus: vi.fn(next),
    download: vi.fn(next),
    cancelDownload: vi.fn(next),
    deleteModel: vi.fn(async (): Promise<ExowattPhononStatus> => ({
      state: "not-downloaded",
      totalBytes: 100,
    })),
    transcribe: vi.fn(input.transcribe ?? (async () => ({ text: "hello", ms: 11 }))),
  } satisfies ExowattPhononBridge;
  return bridge;
}

const noWait = async () => {};

describe("model availability", () => {
  it("defaults to Phonon-2 only where the desktop bridge offers it", () => {
    expect(resolveLocalVoiceModel("phonon-2", true)).toBe("phonon-2");
    expect(resolveLocalVoiceModel("phonon-2", false)).toBe("moonshine-base");
    expect(resolveLocalVoiceModel("whisper-large-v3-turbo", true)).toBe("whisper-large-v3-turbo");
  });

  it("asks the bridge once and treats a missing bridge as unavailable", () => {
    const bridge = fakeBridge({ available: true });
    expect(isPhononAvailable(bridge)).toBe(true);
    expect(isPhononAvailable(bridge)).toBe(true);
    expect(bridge.isAvailable).toHaveBeenCalledTimes(1);
    expect(isPhononAvailable(undefined)).toBe(false);
  });

  it("registers Phonon-2 as a desktop Neural Engine model", () => {
    expect(LOCAL_VOICE_MODELS["phonon-2"]).toMatchObject({
      runtime: "desktop-ane",
      license: "CC-BY-4.0",
      language: "English",
    });
    expect(LOCAL_VOICE_MODELS["moonshine-base"].runtime).toBe("web-worker");
  });
});

describe("desktop download client", () => {
  it("follows the desktop download through Neural Engine preparation to ready", async () => {
    const bridge = fakeBridge({
      statuses: [
        { state: "downloading", downloadedBytes: 40, totalBytes: 100 },
        { state: "preparing" },
        { state: "ready", sizeBytes: 100 },
      ],
    });
    const client = createPhononTranscriptionClient(() => bridge, noWait);
    const progress: AggregatedDownloadProgress[] = [];

    await expect(client.download("phonon-2", (p) => progress.push(p))).resolves.toEqual({
      sizeBytes: 100,
    });
    expect(progress).toEqual([
      { downloaded: 40, total: 100 },
      { downloaded: 1, total: 1, phase: "preparing" },
    ]);
  });

  it("reports a cancelled download distinctly from a failure", async () => {
    const cancelled = fakeBridge({
      statuses: [
        { state: "downloading", downloadedBytes: 1, totalBytes: 100 },
        { state: "not-downloaded", totalBytes: 100 },
      ],
    });
    await expect(
      createPhononTranscriptionClient(() => cancelled, noWait).download("phonon-2"),
    ).rejects.toThrow(PhononDownloadCancelledError);

    const failed = fakeBridge({ statuses: [{ state: "error", message: "checksum mismatch" }] });
    await expect(
      createPhononTranscriptionClient(() => failed, noWait).download("phonon-2"),
    ).rejects.toThrow("checksum mismatch");
  });

  it("re-attaches the status store to a download already running in the desktop", async () => {
    const bridge = fakeBridge({
      statuses: [
        { state: "downloading", downloadedBytes: 10, totalBytes: 100 },
        { state: "downloading", downloadedBytes: 60, totalBytes: 100 },
        { state: "ready", sizeBytes: 100 },
      ],
    });
    const phonon = createPhononTranscriptionClient(() => bridge, noWait);
    const worker = {
      status: vi.fn(async () => ({ cached: false, sizeBytes: 0 })),
      download: vi.fn(async () => ({ sizeBytes: 0 })),
      deleteModel: vi.fn(async () => ({ freedBytes: 0 })),
    };
    const store = new LocalModelStatusStore(
      routeLocalTranscriptionClient((modelId) => (modelId === "phonon-2" ? phonon : worker)),
    );
    const settled = new Promise<void>((resolve) => {
      const unsubscribe = store.subscribe(() => {
        if (store.getSnapshot("phonon-2").kind === "ready") {
          unsubscribe();
          resolve();
        }
      });
    });

    await store.refresh("phonon-2");
    await settled;

    expect(bridge.download).toHaveBeenCalledTimes(1);
    expect(worker.status).not.toHaveBeenCalled();
  });

  it("surfaces an error status from getStatus as an error, not an uncached model", async () => {
    const bridge = fakeBridge({ statuses: [{ state: "error", message: "helper crashed" }] });
    const store = new LocalModelStatusStore(
      routeLocalTranscriptionClient(() => createPhononTranscriptionClient(() => bridge, noWait)),
    );

    await store.refresh("phonon-2");

    expect(store.getSnapshot("phonon-2")).toEqual({ kind: "error", message: "helper crashed" });
  });

  it("surfaces a failed deletion as an error rather than clearing readiness silently", async () => {
    const bridge = fakeBridge({
      statuses: [{ state: "ready", sizeBytes: 100 }],
    });
    bridge.deleteModel.mockResolvedValueOnce({ state: "error", message: "could not remove files" });
    const store = new LocalModelStatusStore(
      routeLocalTranscriptionClient(() => createPhononTranscriptionClient(() => bridge, noWait)),
    );
    await store.refresh("phonon-2");
    expect(store.getSnapshot("phonon-2").kind).toBe("ready");

    await store.delete("phonon-2");

    expect(store.getSnapshot("phonon-2")).toEqual({
      kind: "error",
      message: "could not remove files",
    });
  });

  it("trusts the desktop's own readiness without a renderer completion marker", async () => {
    // e.g. after a reload or on a brand new profile: preparation finished
    // natively, but this renderer never wrote the worker-only marker.
    const bridge = fakeBridge({ statuses: [{ state: "ready", sizeBytes: 100 }] });
    const store = new LocalModelStatusStore(
      routeLocalTranscriptionClient(() => createPhononTranscriptionClient(() => bridge, noWait)),
    );

    await store.refresh("phonon-2");

    expect(store.getSnapshot("phonon-2")).toEqual({ kind: "ready", sizeBytes: 100 });
  });

  it("returns the status store to not-downloaded when the user cancels", async () => {
    const bridge = fakeBridge({
      statuses: [
        { state: "downloading", downloadedBytes: 10, totalBytes: 100 },
        { state: "not-downloaded", totalBytes: 100 },
      ],
    });
    const store = new LocalModelStatusStore(
      routeLocalTranscriptionClient(() => createPhononTranscriptionClient(() => bridge, noWait)),
    );

    await store.download("phonon-2");

    expect(store.getSnapshot("phonon-2")).toEqual({ kind: "not-downloaded" });
  });
});

describe("transcribePcmWithPhonon", () => {
  it("sends 16 kHz PCM to the desktop helper and returns its text", async () => {
    const bridge = fakeBridge();
    const pcm = new Float32Array([0.1, 0.2]);

    await expect(transcribePcmWithPhonon(pcm, new AbortController().signal, bridge)).resolves.toBe(
      "hello",
    );
    expect(bridge.transcribe).toHaveBeenCalledWith(pcm);
  });

  it("discards a result that lands after cancellation", async () => {
    const controller = new AbortController();
    const bridge = fakeBridge({
      transcribe: async () => {
        controller.abort();
        return { text: "late", ms: 1 };
      },
    });

    const error = await transcribePcmWithPhonon(
      new Float32Array(1),
      controller.signal,
      bridge,
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(VoiceTranscriptionError);
    expect((error as VoiceTranscriptionError).code).toBe("cancelled");
  });

  it("settles on cancellation immediately, without waiting for the helper to reply", async () => {
    const controller = new AbortController();
    let resolveHelper!: (value: { text: string; ms: number }) => void;
    const bridge = fakeBridge({
      transcribe: () => new Promise((resolve) => (resolveHelper = resolve)),
    });

    const result = transcribePcmWithPhonon(new Float32Array(1), controller.signal, bridge);
    controller.abort();
    const error = await result.catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(VoiceTranscriptionError);
    expect((error as VoiceTranscriptionError).code).toBe("cancelled");
    // The helper call is still outstanding; its eventual reply is discarded.
    resolveHelper({ text: "late", ms: 1 });
  });

  it("wraps helper failures in the dictation error contract", async () => {
    const bridge = fakeBridge({
      transcribe: async () => {
        throw new Error("Error invoking remote method: helper exited");
      },
    });

    const error = await transcribePcmWithPhonon(
      new Float32Array(1),
      new AbortController().signal,
      bridge,
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(VoiceTranscriptionError);
    expect((error as VoiceTranscriptionError).code).toBe("transcription-failed");
  });

  it("refuses to run where Phonon-2 is unavailable", async () => {
    const bridge = fakeBridge({ available: false });

    await expect(
      transcribePcmWithPhonon(new Float32Array(1), new AbortController().signal, bridge),
    ).rejects.toThrow("Phonon-2 needs the P3 Code desktop app on an Apple silicon Mac.");
    expect(bridge.transcribe).not.toHaveBeenCalled();
  });
});
