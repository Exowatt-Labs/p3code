import { expect, it } from "vite-plus/test";
import { LocalModelStatusStore, type LocalVoiceReadyMarkerStore } from "./localModelStatusStore";
import type { LocalTranscriptionClientLike } from "./localTranscriptionClient";
import type { AggregatedDownloadProgress } from "./progressAggregator";

function createFakeClient(overrides: Partial<LocalTranscriptionClientLike> = {}) {
  const fake: LocalTranscriptionClientLike = {
    status: async () => ({ cached: false, sizeBytes: 0 }),
    download: async () => ({ sizeBytes: 0 }),
    deleteModel: async () => ({ freedBytes: 0 }),
    ...overrides,
  };
  return fake;
}

/** A fake, in-memory completion-marker store, optionally pre-seeded to simulate a prior session. */
function createFakeMarkerStore(initialKeys: readonly string[] = []): LocalVoiceReadyMarkerStore {
  const memory = new Map(initialKeys.map((key) => [key, "1"]));
  return {
    getItem: (key) => memory.get(key) ?? null,
    setItem: (key, value) => void memory.set(key, value),
    removeItem: (key) => void memory.delete(key),
  };
}

it("starts unknown and resolves to not-downloaded after a refresh finds nothing cached", async () => {
  const store = new LocalModelStatusStore(createFakeClient());
  expect(store.getSnapshot("moonshine-base")).toEqual({ kind: "unknown" });

  await store.refresh("moonshine-base");
  expect(store.getSnapshot("moonshine-base")).toEqual({ kind: "not-downloaded" });
  expect(store.isReady("moonshine-base")).toBe(false);
});

it("resolves to ready with the cached size when a refresh finds the model cached and completion-marked", async () => {
  const store = new LocalModelStatusStore(
    createFakeClient({ status: async () => ({ cached: true, sizeBytes: 161_061_273 }) }),
    createFakeMarkerStore(["p3.localVoiceModel.ready.moonshine-base"]),
  );

  await store.refresh("moonshine-base");
  expect(store.getSnapshot("moonshine-base")).toEqual({ kind: "ready", sizeBytes: 161_061_273 });
  expect(store.isReady("moonshine-base")).toBe(true);
});

it("treats a cached-but-unmarked (partial) download as not-downloaded and clears the stale marker", async () => {
  // Finding 4: Cache Storage having *some* entries (worker's `cached: entries.length > 0`)
  // is true mid-download, long before the model is actually usable.
  const markers = createFakeMarkerStore();
  const store = new LocalModelStatusStore(
    createFakeClient({ status: async () => ({ cached: true, sizeBytes: 40_000_000 }) }),
    markers,
  );

  await store.refresh("moonshine-base");
  expect(store.getSnapshot("moonshine-base")).toEqual({ kind: "not-downloaded" });
  expect(store.isReady("moonshine-base")).toBe(false);
});

it("clears a stale completion marker when the cache no longer has the model", async () => {
  const markers = createFakeMarkerStore(["p3.localVoiceModel.ready.moonshine-base"]);
  const store = new LocalModelStatusStore(
    createFakeClient({ status: async () => ({ cached: false, sizeBytes: 0 }) }),
    markers,
  );

  await store.refresh("moonshine-base");
  expect(store.getSnapshot("moonshine-base")).toEqual({ kind: "not-downloaded" });
  expect(markers.getItem("p3.localVoiceModel.ready.moonshine-base")).toBeNull();
});

it("writes the completion marker only once a download fully resolves, and it survives a fresh store instance", async () => {
  const markers = createFakeMarkerStore();
  const client = createFakeClient({
    status: async () => ({ cached: true, sizeBytes: 161_061_273 }),
    download: async () => ({ sizeBytes: 161_061_273 }),
  });
  const firstSessionStore = new LocalModelStatusStore(client, markers);

  await firstSessionStore.download("moonshine-base");
  expect(markers.getItem("p3.localVoiceModel.ready.moonshine-base")).toBe("1");

  // A fresh store instance (simulating a restart) sharing the same persisted
  // marker store must recognize the model as ready without re-downloading.
  const freshStore = new LocalModelStatusStore(client, markers);
  expect(freshStore.getSnapshot("moonshine-base")).toEqual({ kind: "unknown" });
  await freshStore.refresh("moonshine-base");
  expect(freshStore.getSnapshot("moonshine-base")).toEqual({
    kind: "ready",
    sizeBytes: 161_061_273,
  });
});

it("reports download progress as it streams in and lands on ready", async () => {
  let onProgress: ((progress: AggregatedDownloadProgress) => void) | undefined;
  const store = new LocalModelStatusStore(
    createFakeClient({
      download: async (_modelId, progress) => {
        onProgress = progress;
        onProgress?.({ downloaded: 10, total: 100 });
        onProgress?.({ downloaded: 100, total: 100 });
        return { sizeBytes: 161_061_273 };
      },
    }),
  );

  const notifications: string[] = [];
  store.subscribe(() => notifications.push(store.getSnapshot("moonshine-base").kind));

  await store.download("moonshine-base");

  expect(store.getSnapshot("moonshine-base")).toEqual({
    kind: "ready",
    sizeBytes: 161_061_273,
  });
  expect(notifications).toEqual(["downloading", "downloading", "downloading", "ready"]);
});

it("moves to error and keeps a readable message when the download fails", async () => {
  const store = new LocalModelStatusStore(
    createFakeClient({
      download: async () => {
        throw new Error("network unreachable");
      },
    }),
  );

  await store.download("moonshine-base");
  expect(store.getSnapshot("moonshine-base")).toEqual({
    kind: "error",
    message: "network unreachable",
  });
  expect(store.isReady("moonshine-base")).toBe(false);
});

it("does not start a second download while one is already in flight", async () => {
  let downloadCalls = 0;
  const { promise, resolve } = Promise.withResolvers<{ sizeBytes: number }>();
  const store = new LocalModelStatusStore(
    createFakeClient({
      download: async () => {
        downloadCalls++;
        return promise;
      },
    }),
  );

  const first = store.download("moonshine-base");
  const second = store.download("moonshine-base");
  resolve({ sizeBytes: 1 });
  await Promise.all([first, second]);

  expect(downloadCalls).toBe(1);
});

it("deletes a ready model back to not-downloaded and clears its completion marker", async () => {
  let deleteCalls = 0;
  const markers = createFakeMarkerStore(["p3.localVoiceModel.ready.moonshine-base"]);
  const store = new LocalModelStatusStore(
    createFakeClient({
      status: async () => ({ cached: true, sizeBytes: 500 }),
      deleteModel: async () => {
        deleteCalls++;
        return { freedBytes: 500 };
      },
    }),
    markers,
  );
  await store.refresh("moonshine-base");

  await store.delete("moonshine-base");
  expect(store.getSnapshot("moonshine-base")).toEqual({ kind: "not-downloaded" });
  expect(deleteCalls).toBe(1);
  expect(markers.getItem("p3.localVoiceModel.ready.moonshine-base")).toBeNull();
});

it("tracks models independently", async () => {
  const store = new LocalModelStatusStore(
    createFakeClient({
      status: async (modelId) =>
        modelId === "whisper-large-v3-turbo"
          ? { cached: true, sizeBytes: 100 }
          : { cached: false, sizeBytes: 0 },
    }),
    createFakeMarkerStore(["p3.localVoiceModel.ready.whisper-large-v3-turbo"]),
  );

  await Promise.all([store.refresh("moonshine-base"), store.refresh("whisper-large-v3-turbo")]);

  expect(store.getSnapshot("moonshine-base")).toEqual({ kind: "not-downloaded" });
  expect(store.getSnapshot("whisper-large-v3-turbo")).toEqual({ kind: "ready", sizeBytes: 100 });
});
