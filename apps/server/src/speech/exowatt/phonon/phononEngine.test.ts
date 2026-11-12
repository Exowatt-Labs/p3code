// @effect-diagnostics nodeBuiltinImport:off -- Temp model folders and a fake helper; no process is spawned.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { loadPhononSpeechModel, type PhononEngineHelper } from "./phononEngine.ts";
import { PhononModelDownloader } from "./PhononModelDownloader.ts";
import { PhononModelPreparation } from "./PhononModelPreparation.ts";
import { fakeFetch, fakeModel, makeTempDir, touchCompiledModel } from "./phononTestFixtures.ts";

const SOURCE = "Phonon-2.mlpackage";
const model = fakeModel({
  "manifest.json": '{"multifunction":"Phonon-2.mlpackage"}',
  "Phonon-2.mlpackage/Data/weights/weight.bin": "0123456789abcdefghijklmnopqrstuvwxyz",
});
const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => NodeFSP.rm(dir, { recursive: true, force: true })),
  );
});

function fakeHelper(transcribe: (pcmPath: string) => Promise<string>) {
  let running = true;
  const exits = new Set<(error: Error) => void>();
  const stop = vi.fn(() => {
    if (!running) return;
    running = false;
    for (const listener of exits) listener(new Error("stopped"));
  });
  const helper: PhononEngineHelper = {
    ready: Promise.resolve(),
    get isRunning() {
      return running;
    },
    transcribePcmFile: async (pcmPath) => ({ text: await transcribe(pcmPath), ms: 1 }),
    onExit: (listener) => {
      exits.add(listener);
      return () => exits.delete(listener);
    },
    stop,
  };
  return { helper, stop };
}

async function makePreparation(
  startHelper: (modelDir: string) => { ready: Promise<unknown>; stop(): void },
) {
  const rootDir = await makeTempDir();
  tempDirs.push(rootDir);
  const cacheDir = NodePath.join(rootDir, "cache");
  await NodeFSP.mkdir(cacheDir);
  const { fetch } = fakeFetch(model.bytes);
  return {
    cacheDir,
    preparation: new PhononModelPreparation({
      downloader: new PhononModelDownloader({
        rootDir: NodePath.join(rootDir, "phonon-2"),
        revision: "rev1",
        files: model.files,
        fileUrl: (file) => `fake://${encodeURIComponent(file.path)}`,
        fetch,
      }),
      sourcePackage: SOURCE,
      helperCacheDir: cacheDir,
      startHelper,
    }),
  };
}

it("downloads, compiles once for the Neural Engine, then drops the source package", async () => {
  const stop = vi.fn();
  const startHelper = vi.fn((modelDir: string) => {
    touchCompiledModel(modelDir, SOURCE);
    return { ready: Promise.resolve(), stop };
  });
  const { preparation, cacheDir } = await makePreparation(startHelper);
  const progress: number[] = [];
  const onVerificationStart = vi.fn();
  expect(await preparation.isPrepared()).toBe(false);

  const modelDir = await preparation.download(new AbortController().signal, {
    onProgress: (bytes) => progress.push(bytes),
    onVerificationStart,
  });

  expect(await preparation.isPrepared()).toBe(true);
  expect(progress.at(-1)).toBe(preparation.totalBytes);
  expect(onVerificationStart).toHaveBeenCalledTimes(1);
  expect(stop).toHaveBeenCalledTimes(1);
  await expect(NodeFSP.stat(NodePath.join(modelDir, SOURCE))).rejects.toThrow();
  await preparation.download(new AbortController().signal);
  expect(startHelper).toHaveBeenCalledTimes(1);

  // A prepared marker whose compiled model vanished starts over from a fresh download.
  await NodeFSP.rm(NodePath.join(modelDir, "Phonon-2.mlmodelc"), { recursive: true });
  expect(await preparation.isPrepared()).toBe(false);
  await preparation.download(new AbortController().signal);
  expect(startHelper).toHaveBeenCalledTimes(2);
  expect(await preparation.isPrepared()).toBe(true);

  await preparation.remove();
  expect(await preparation.isPrepared()).toBe(false);
  await expect(NodeFSP.stat(cacheDir)).rejects.toThrow();
});

it("leaves the model unprepared when the compile fails", async () => {
  const { preparation } = await makePreparation(() => ({
    ready: Promise.reject(new Error("Neural Engine unavailable")),
    stop: () => {},
  }));
  await expect(preparation.download(new AbortController().signal)).rejects.toThrow(
    "Neural Engine unavailable",
  );
  expect(await preparation.isPrepared()).toBe(false);
});

it("buffers a stream, previews it, decodes it whole on finish and cleans up its PCM files", async () => {
  const modelDir = await makeTempDir();
  tempDirs.push(modelDir);
  const lengths: number[] = [];
  const { helper, stop } = fakeHelper(async (pcmPath) => {
    lengths.push((await NodeFSP.stat(pcmPath)).size / 4);
    return ` heard ${lengths.length} `;
  });
  const loaded = await loadPhononSpeechModel({
    modelDir,
    signal: new AbortController().signal,
    startHelper: () => helper,
  });
  expect(loaded.supportsStreaming).toBe(false);
  await loaded.begin({ timestamps: "none" }, false);
  const second = new Float32Array(16_000);
  expect(await loaded.feed(second)).toEqual({ revision: 1, text: null });
  expect(await loaded.feed(second)).toEqual({
    revision: 2,
    text: { committed: "", tentative: "heard 1" },
  });
  expect(await loaded.finish()).toBe("heard 2");
  expect(lengths).toEqual([32_000, 32_000]);
  expect(await NodeFSP.readdir(NodePath.join(modelDir, ".p3-pcm"))).toEqual([]);
  await loaded.dispose();
  expect(stop).toHaveBeenCalled();
});

it("fails a reset while a cancelled preview is still decoding, so the caller drops the helper", async () => {
  vi.useFakeTimers();
  try {
    const modelDir = await makeTempDir();
    tempDirs.push(modelDir);
    const asked = Promise.withResolvers<void>();
    const { helper } = fakeHelper(() => {
      asked.resolve();
      return new Promise<string>(() => {});
    });
    const loaded = await loadPhononSpeechModel({
      modelDir,
      signal: new AbortController().signal,
      startHelper: () => helper,
    });
    await loaded.begin({ timestamps: "none" }, false);
    void loaded.feed(new Float32Array(32_000)).catch(() => undefined);
    await asked.promise;
    const reset = expect(loaded.reset()).rejects.toThrow("reset timed out");
    await vi.advanceTimersByTimeAsync(1_000);
    await reset;
  } finally {
    vi.useRealTimers();
  }
});

it("stops a helper that never answers once the request deadline passes", async () => {
  vi.useFakeTimers();
  try {
    const modelDir = await makeTempDir();
    tempDirs.push(modelDir);
    const asked = Promise.withResolvers<void>();
    const { helper, stop } = fakeHelper(() => {
      asked.resolve();
      return new Promise<string>(() => {});
    });
    const loaded = await loadPhononSpeechModel({
      modelDir,
      signal: new AbortController().signal,
      startHelper: () => helper,
    });
    const pending = loaded.transcribe(new Float32Array(16_000), { timestamps: "none" }, false);
    const settled = expect(pending).rejects.toThrow("timed out after 30000 ms");
    await asked.promise;
    await vi.advanceTimersByTimeAsync(30_000);
    await settled;
    expect(stop).toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps previewing a long dictation by committing its older audio at a pause", async () => {
  const modelDir = await makeTempDir();
  tempDirs.push(modelDir);
  const lengths: number[] = [];
  const { helper } = fakeHelper(async (pcmPath) => {
    lengths.push((await NodeFSP.stat(pcmPath)).size / 4);
    return `part${lengths.length}`;
  });
  const loaded = await loadPhononSpeechModel({
    modelDir,
    signal: new AbortController().signal,
    startHelper: () => helper,
  });
  await loaded.begin({ timestamps: "none" }, false);
  // 60 s of speech-level audio in 1.5 s chunks, with one silent frame at 40 s.
  const updates: Array<Awaited<ReturnType<typeof loaded.feed>>> = [];
  for (let second = 0; second < 60; second += 1.5) {
    const chunk = new Float32Array(24_000).fill(0.5);
    if (second === 39) chunk.fill(0, 16_000, 17_600);
    updates.push(await loaded.feed(chunk));
  }
  // Every feed past the old 30 s cap still produces a preview.
  expect(updates.every((update) => update.text !== null)).toBe(true);
  // No preview decodes more than the 20 s tail cap plus one step.
  expect(Math.max(...lengths)).toBeLessThanOrEqual(21.5 * 16_000);
  const last = updates.at(-1)!.text!;
  expect(last.committed).toMatch(/^(part\d+ )+$/);
  expect(last.tentative).toMatch(/^part\d+$/);
  // Commits on even audio take the 8 s minimum (to 8, 16, 24 s); the next one cuts at the
  // silent frame at 40 s instead, so it decodes 24 s to 40 s.
  expect(lengths).toContain(16 * 16_000);
  lengths.length = 0;
  await loaded.finish();
  expect(lengths).toEqual([60 * 16_000]);
});

it("drops a preview that finishes decoding after its stream was reset", async () => {
  const modelDir = await makeTempDir();
  tempDirs.push(modelDir);
  const decodes: Array<PromiseWithResolvers<string>> = [];
  const { helper } = fakeHelper(() => {
    const pending = Promise.withResolvers<string>();
    decodes.push(pending);
    return pending.promise;
  });
  const loaded = await loadPhononSpeechModel({
    modelDir,
    signal: new AbortController().signal,
    startHelper: () => helper,
  });
  await loaded.begin({ timestamps: "none" }, false);
  for (let fed = 0; fed < 13; fed += 1) {
    const update = loaded.feed(new Float32Array(24_000).fill(0.5));
    await vi.waitFor(() => expect(decodes.length).toBeGreaterThan(0));
    decodes.shift()!.resolve("tail");
    await update;
  }
  // 21 s of audio: this preview commits a head first; reset while that head is decoding.
  const stale = loaded.feed(new Float32Array(24_000).fill(0.5));
  await vi.waitFor(() => expect(decodes.length).toBe(1));
  const reset = loaded.reset();
  decodes.shift()!.resolve("stale head");
  await reset;
  expect(await stale).toEqual({ revision: 0, text: null });
  // No second decode was started for the cancelled stream.
  expect(decodes).toHaveLength(0);
  await loaded.begin({ timestamps: "none" }, false);
  const fresh = loaded.feed(new Float32Array(32_000));
  await vi.waitFor(() => expect(decodes.length).toBe(1));
  decodes.shift()!.resolve("fresh");
  expect(await fresh).toEqual({ revision: 1, text: { committed: "", tentative: "fresh" } });
});
