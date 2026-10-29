import { expect, it } from "vite-plus/test";
import { LocalModelStatusStore } from "./localModelStatusStore";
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

it("starts unknown and resolves to not-downloaded after a refresh finds nothing cached", async () => {
  const store = new LocalModelStatusStore(createFakeClient());
  expect(store.getSnapshot("moonshine-base")).toEqual({ kind: "unknown" });

  await store.refresh("moonshine-base");
  expect(store.getSnapshot("moonshine-base")).toEqual({ kind: "not-downloaded" });
  expect(store.isReady("moonshine-base")).toBe(false);
});

it("resolves to ready with the cached size when a refresh finds the model cached", async () => {
  const store = new LocalModelStatusStore(
    createFakeClient({ status: async () => ({ cached: true, sizeBytes: 161_061_273 }) }),
  );

  await store.refresh("moonshine-base");
  expect(store.getSnapshot("moonshine-base")).toEqual({ kind: "ready", sizeBytes: 161_061_273 });
  expect(store.isReady("moonshine-base")).toBe(true);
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

it("deletes a ready model back to not-downloaded", async () => {
  let deleteCalls = 0;
  const store = new LocalModelStatusStore(
    createFakeClient({
      status: async () => ({ cached: true, sizeBytes: 500 }),
      deleteModel: async () => {
        deleteCalls++;
        return { freedBytes: 500 };
      },
    }),
  );
  await store.refresh("moonshine-base");

  await store.delete("moonshine-base");
  expect(store.getSnapshot("moonshine-base")).toEqual({ kind: "not-downloaded" });
  expect(deleteCalls).toBe(1);
});

it("tracks models independently", async () => {
  const store = new LocalModelStatusStore(
    createFakeClient({
      status: async (modelId) =>
        modelId === "whisper-large-v3-turbo"
          ? { cached: true, sizeBytes: 100 }
          : { cached: false, sizeBytes: 0 },
    }),
  );

  await Promise.all([store.refresh("moonshine-base"), store.refresh("whisper-large-v3-turbo")]);

  expect(store.getSnapshot("moonshine-base")).toEqual({ kind: "not-downloaded" });
  expect(store.getSnapshot("whisper-large-v3-turbo")).toEqual({ kind: "ready", sizeBytes: 100 });
});
