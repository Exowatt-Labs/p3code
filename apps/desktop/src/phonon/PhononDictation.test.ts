// @effect-diagnostics nodeBuiltinImport:off -- Isolated temp dirs and a fake helper; no model or helper runs.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  type PhononAvailability,
  PhononDictation,
  type PhononHelperHandle,
  resolvePhononAvailability,
} from "./PhononDictation.ts";
import { PhononModelDownloader } from "./PhononModelDownloader.ts";
import {
  deferred,
  fakeFetch,
  fakeModel,
  makeTempDir,
  touchCompiledModel,
} from "./phononTestFixtures.ts";

const model = fakeModel({
  "manifest.json": "{}",
  "decoder.bin": "decoder-bytes",
  "model.mlpackage/weights.bin": "package-weights",
});
const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => NodeFSP.rm(dir, { recursive: true, force: true })),
  );
});

function fakeHelper() {
  const ready = deferred<unknown>();
  const exitListeners = new Set<(error: Error) => void>();
  const transcribedPcm: number[][] = [];
  const handle = {
    ready: ready.promise,
    isRunning: true as boolean,
    transcribePcmFile: vi.fn(async (pcmPath: string) => {
      const bytes = await NodeFSP.readFile(pcmPath);
      transcribedPcm.push(
        Array.from(new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4)),
      );
      return { text: "the purple hedgehog", ms: 11 };
    }),
    onExit: (listener: (error: Error) => void) => {
      exitListeners.add(listener);
      return () => exitListeners.delete(listener);
    },
    stop: vi.fn(() => {
      handle.isRunning = false;
      ready.reject(new Error("The Phonon helper exited (SIGTERM)"));
    }),
  } satisfies PhononHelperHandle;
  return { handle, ready, transcribedPcm };
}

async function setup(
  input: {
    readonly availability?: PhononAvailability;
    readonly gate?: Promise<void>;
    readonly idleMs?: number;
  } = {},
) {
  const rootDir = await makeTempDir();
  tempDirs.push(rootDir);
  const helpers: ReturnType<typeof fakeHelper>[] = [];
  const helperStarts = Array.from({ length: 3 }, () => deferred<ReturnType<typeof fakeHelper>>());
  const { fetch } = fakeFetch(model.bytes, (filePath) =>
    filePath === "decoder.bin" && input.gate ? { gate: input.gate } : {},
  );
  const downloader = new PhononModelDownloader({
    rootDir: NodePath.join(rootDir, "models"),
    revision: "rev1",
    files: model.files,
    fileUrl: (file) => `fake://${encodeURIComponent(file.path)}`,
    fetch,
  });
  const dictation = new PhononDictation({
    availability: input.availability ?? { available: true },
    downloader,
    tempDir: NodePath.join(rootDir, "tmp"),
    sourcePackage: "model.mlpackage",
    helperCacheDir: NodePath.join(rootDir, "helper-cache"),
    ...(input.idleMs === undefined ? {} : { idleMs: input.idleMs }),
    startHelper: () => {
      touchCompiledModel(downloader.modelDir, "model.mlpackage");
      const helper = fakeHelper();
      helpers.push(helper);
      helperStarts[helpers.length - 1]!.resolve(helper);
      return helper.handle;
    },
  });
  /** The n-th helper the service starts (0-based). */
  const nthHelper = (n: number) => helperStarts[n]!.promise;
  return { dictation, downloader, helpers, helperStarted: nthHelper(0), nthHelper, rootDir };
}

describe("resolvePhononAvailability", () => {
  const capable = {
    platform: "darwin",
    arch: "arm64",
    darwinRelease: "24.1.0",
    helperPath: "/app/p3-phonon-helper",
  } as const;

  it("is available only on Apple silicon Macs with macOS 15 and the helper", () => {
    expect(resolvePhononAvailability(capable)).toEqual({ available: true });
    expect(resolvePhononAvailability({ ...capable, platform: "linux" }).available).toBe(false);
    expect(resolvePhononAvailability({ ...capable, platform: "win32" }).available).toBe(false);
    expect(resolvePhononAvailability({ ...capable, arch: "x64" }).available).toBe(false);
    expect(resolvePhononAvailability({ ...capable, darwinRelease: "23.6.0" }).available).toBe(
      false,
    );
    expect(resolvePhononAvailability({ ...capable, helperPath: null }).available).toBe(false);
  });
});

it("reports unavailable and never downloads off capable Macs", async () => {
  const { dictation, downloader } = await setup({
    availability: { available: false, reason: "Phonon-2 needs macOS." },
  });

  expect(await dictation.download()).toEqual({
    state: "unavailable",
    reason: "Phonon-2 needs macOS.",
  });
  expect(await downloader.isComplete()).toBe(false);
});

it("moves from not-downloaded through downloading and preparing to ready", async () => {
  const gate = deferred();
  const { dictation, downloader, helperStarted } = await setup({ gate: gate.promise });

  expect(await dictation.getStatus()).toEqual({
    state: "not-downloaded",
    totalBytes: model.files.reduce((total, file) => total + file.sizeBytes, 0),
  });
  expect((await dictation.download()).state).toBe("downloading");

  gate.resolve();
  const helper = await helperStarted;
  expect(await dictation.getStatus()).toEqual({ state: "preparing" });

  helper.ready.resolve({ loadMs: 60_000 });
  await dictation.settled();
  expect(await dictation.getStatus()).toMatchObject({ state: "ready" });
  // The compiled copy replaces the source package once preparation succeeds.
  await expect(
    NodeFSP.stat(NodePath.join(downloader.modelDir, "model.mlpackage")),
  ).rejects.toThrow();
});

it("resumes Neural Engine preparation that an app quit interrupted", async () => {
  const first = await setup();
  await first.dictation.download();
  await first.helperStarted;
  first.dictation.dispose();
  await first.dictation.settled();

  // A fresh service over the same folder: downloaded, never prepared.
  const restarted = new PhononDictation({
    availability: { available: true },
    downloader: first.downloader,
    tempDir: NodePath.join(first.rootDir, "tmp"),
    sourcePackage: "model.mlpackage",
    helperCacheDir: NodePath.join(first.rootDir, "helper-cache"),
    startHelper: () => {
      touchCompiledModel(first.downloader.modelDir, "model.mlpackage");
      const helper = fakeHelper();
      helper.ready.resolve({});
      return helper.handle;
    },
  });
  expect(await restarted.getStatus()).toEqual({ state: "preparing" });
  await restarted.settled();
  expect((await restarted.getStatus()).state).toBe("ready");
});

it("surfaces a failed preparation and retries it with a fresh helper", async () => {
  const { dictation, nthHelper } = await setup();
  await dictation.download();
  const first = await nthHelper(0);
  first.ready.reject(new Error("Neural Engine compile failed"));
  await dictation.settled();

  expect(await dictation.getStatus()).toEqual({
    state: "error",
    message: "Neural Engine compile failed",
  });
  expect(first.handle.stop).toHaveBeenCalled();

  await dictation.download();
  (await nthHelper(1)).ready.resolve({});
  await dictation.settled();
  expect((await dictation.getStatus()).state).toBe("ready");
});

it("transcribes PCM through the helper via a temp file it removes afterwards", async () => {
  const { dictation, helperStarted, rootDir } = await setup();
  await dictation.download();
  const helper = await helperStarted;
  helper.ready.resolve({});
  await dictation.settled();

  const pcm = new Float32Array([0.25, -0.5, 1]);
  const result = await dictation.transcribe(new Uint8Array(pcm.buffer));

  expect(result).toEqual({ text: "the purple hedgehog", ms: 11 });
  expect(helper.transcribedPcm).toEqual([[0.25, -0.5, 1]]);
  expect(await NodeFSP.readdir(NodePath.join(rootDir, "tmp"))).toEqual([]);
});

it("refuses to transcribe before the model is ready", async () => {
  const { dictation } = await setup();

  await expect(dictation.transcribe(new Uint8Array(4))).rejects.toThrow(
    "Phonon-2 is not ready on this Mac yet.",
  );
});

it("cancels a download back to not-downloaded", async () => {
  const gate = deferred();
  const { dictation } = await setup({ gate: gate.promise });
  await dictation.download();

  const cancelled = dictation.cancelDownload();
  gate.resolve();

  expect((await cancelled).state).toBe("not-downloaded");
});

it("deletes the model, stops the helper, and can download again", async () => {
  const { dictation, downloader, helperStarted } = await setup();
  await dictation.download();
  const helper = await helperStarted;
  helper.ready.resolve({});
  await dictation.settled();

  expect((await dictation.deleteModel()).state).toBe("not-downloaded");
  expect(helper.handle.stop).toHaveBeenCalled();
  await expect(NodeFSP.stat(downloader.modelDir)).rejects.toThrow();
});

it("excludes a stale .compiling-* staging dir from the reported model size", async () => {
  const { dictation, downloader, helperStarted } = await setup();
  await dictation.download();
  const helper = await helperStarted;
  helper.ready.resolve({});
  await dictation.settled();
  const before = await dictation.getStatus();
  expect(before).toMatchObject({ state: "ready" });

  await NodeFSP.mkdir(NodePath.join(downloader.modelDir, ".compiling-1234.mlmodelc"), {
    recursive: true,
  });
  await NodeFSP.writeFile(
    NodePath.join(downloader.modelDir, ".compiling-1234.mlmodelc", "stray.bin"),
    "x".repeat(1_000),
  );

  expect(await dictation.getStatus()).toEqual(before);
});

it("wipes stray temp-dir leftovers from a crashed prior run on first use", async () => {
  const { dictation, rootDir, helperStarted } = await setup();
  const tempDir = NodePath.join(rootDir, "tmp");
  await NodeFSP.mkdir(tempDir, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(tempDir, "orphan.f32"), "stale");

  await dictation.download();
  const helper = await helperStarted;
  helper.ready.resolve({});
  await dictation.settled();

  await dictation.transcribe(new Uint8Array(4));

  expect(await NodeFSP.readdir(tempDir)).toEqual([]);
});

it("deletes the Core ML Neural Engine cache (keyed by the helper's name) too", async () => {
  const { dictation, rootDir, helperStarted } = await setup();
  await dictation.download();
  const helper = await helperStarted;
  helper.ready.resolve({});
  await dictation.settled();
  const helperCacheDir = NodePath.join(rootDir, "helper-cache");
  await NodeFSP.mkdir(NodePath.join(helperCacheDir, "com.apple.e5rt.e5bundlecache"), {
    recursive: true,
  });

  await dictation.deleteModel();

  await expect(NodeFSP.stat(helperCacheDir)).rejects.toThrow();
});

it("treats a prepared marker without the compiled model as corrupt and re-offers the download", async () => {
  const { dictation, downloader, helperStarted, nthHelper } = await setup();
  await dictation.download();
  const helper = await helperStarted;
  helper.ready.resolve({});
  await dictation.settled();
  expect((await dictation.getStatus()).state).toBe("ready");

  // Something removed the compiled model but left the marker behind.
  await NodeFSP.rm(NodePath.join(downloader.modelDir, "model.mlmodelc"), {
    recursive: true,
    force: true,
  });

  expect(await dictation.getStatus()).toEqual({
    state: "not-downloaded",
    totalBytes: downloader.totalBytes,
  });
  expect(await downloader.isComplete()).toBe(false);
  // The resident helper served the deleted model, so recovery must stop it.
  expect(helper.handle.stop).toHaveBeenCalled();

  // A fresh download prepares again with a new helper and ends ready.
  const nextStarted = nthHelper(1);
  await dictation.download();
  const next = await nextStarted;
  next.ready.resolve({});
  await dictation.settled();
  expect((await dictation.getStatus()).state).toBe("ready");
});

it("refuses a PCM clip over the 10-minute cap without starting the helper", async () => {
  const { dictation, helperStarted } = await setup();
  await dictation.download();
  const helper = await helperStarted;
  helper.ready.resolve({});
  await dictation.settled();

  const tooLong = new Uint8Array(10 * 60 * 16_000 * 4 + 4);
  await expect(dictation.transcribe(tooLong)).rejects.toThrow(/too long/);
  expect(helper.handle.transcribePcmFile).not.toHaveBeenCalled();
});

it("clears the idle timer before transcribing so an in-flight request is never SIGTERM'd", async () => {
  vi.useFakeTimers();
  try {
    const { dictation, helperStarted } = await setup({ idleMs: 1_000 });
    await dictation.download();
    const helper = await helperStarted;
    helper.ready.resolve({});
    await dictation.settled();
    // Idle timer armed after preparation; advance almost to its deadline.
    await vi.advanceTimersByTimeAsync(900);
    expect(helper.handle.stop).not.toHaveBeenCalled();

    const pending = deferred<{ text: string; ms: number }>();
    helper.handle.transcribePcmFile.mockImplementationOnce(() => pending.promise);
    const transcribing = dictation.transcribe(new Uint8Array(4));
    // Well past the old idle deadline, but a transcribe is in flight.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(helper.handle.stop).not.toHaveBeenCalled();

    pending.resolve({ text: "ok", ms: 1 });
    await transcribing;
    // Idle again: the timer re-arms from here and eventually fires.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(helper.handle.stop).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("times out a stuck transcribe at the 30s floor and stops the helper", async () => {
  vi.useFakeTimers();
  try {
    const { dictation, helperStarted } = await setup();
    await dictation.download();
    const helper = await helperStarted;
    helper.ready.resolve({});
    await dictation.settled();

    const stuck = deferred<{ text: string; ms: number }>();
    const called = deferred<void>();
    helper.handle.transcribePcmFile.mockImplementationOnce(() => {
      called.resolve();
      return stuck.promise;
    });
    // ~0 s of audio: the 30 s floor applies.
    const transcribing = dictation.transcribe(new Uint8Array(4));
    transcribing.catch(() => undefined);
    // A real await, so the fs-backed readiness checks actually run and the
    // timeout's setTimeout is scheduled before the fake clock advances.
    await called.promise;

    await vi.advanceTimersByTimeAsync(30_000);
    await expect(transcribing).rejects.toThrow(/timed out/);
    expect(helper.handle.stop).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("scales the transcribe timeout to 3x audio duration once that exceeds the 30s floor", async () => {
  vi.useFakeTimers();
  try {
    const { dictation, helperStarted } = await setup();
    await dictation.download();
    const helper = await helperStarted;
    helper.ready.resolve({});
    await dictation.settled();

    const stuck = deferred<{ text: string; ms: number }>();
    const called = deferred<void>();
    helper.handle.transcribePcmFile.mockImplementationOnce(() => {
      called.resolve();
      return stuck.promise;
    });
    const twentySecondsOfAudio = new Uint8Array(20 * 16_000 * 4);
    const transcribing = dictation.transcribe(twentySecondsOfAudio);
    transcribing.catch(() => undefined);
    await called.promise;

    await vi.advanceTimersByTimeAsync(30_000);
    expect(helper.handle.stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(transcribing).rejects.toThrow(/timed out/);
    expect(helper.handle.stop).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
