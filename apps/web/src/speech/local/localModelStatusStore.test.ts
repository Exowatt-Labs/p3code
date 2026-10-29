import { expect, it } from "vite-plus/test";
import { backendVariantKey } from "./deviceCapabilities";
import { LocalModelStatusStore, type LocalVoiceReadyMarkerStore } from "./localModelStatusStore";
import type { LocalTranscriptionClientLike } from "./localTranscriptionClient";
import { LOCAL_VOICE_MODELS } from "./models";
import type { AggregatedDownloadProgress } from "./progressAggregator";

const whisper = LOCAL_VOICE_MODELS["whisper-large-v3-turbo"];
const webgpuVariant = backendVariantKey({ device: "webgpu", dtype: whisper.dtype.webgpu });
const wasmVariant = backendVariantKey({ device: "wasm", dtype: whisper.dtype.wasm });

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
    createFakeMarkerStore(["p3.localVoiceModel.ready.moonshine-base.unspecified"]),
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
  const markers = createFakeMarkerStore(["p3.localVoiceModel.ready.moonshine-base.unspecified"]);
  const store = new LocalModelStatusStore(
    createFakeClient({ status: async () => ({ cached: false, sizeBytes: 0 }) }),
    markers,
  );

  await store.refresh("moonshine-base");
  expect(store.getSnapshot("moonshine-base")).toEqual({ kind: "not-downloaded" });
  expect(markers.getItem("p3.localVoiceModel.ready.moonshine-base.unspecified")).toBeNull();
});

it("writes the completion marker only once a download fully resolves, and it survives a fresh store instance", async () => {
  const markers = createFakeMarkerStore();
  const client = createFakeClient({
    status: async () => ({ cached: true, sizeBytes: 161_061_273 }),
    download: async () => ({ sizeBytes: 161_061_273 }),
  });
  const firstSessionStore = new LocalModelStatusStore(client, markers);

  await firstSessionStore.download("moonshine-base");
  expect(markers.getItem("p3.localVoiceModel.ready.moonshine-base.unspecified")).toBe("1");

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
  const markers = createFakeMarkerStore(["p3.localVoiceModel.ready.moonshine-base.unspecified"]);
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
  expect(markers.getItem("p3.localVoiceModel.ready.moonshine-base.unspecified")).toBeNull();
});

it("tracks models independently", async () => {
  const store = new LocalModelStatusStore(
    createFakeClient({
      status: async (modelId) =>
        modelId === "whisper-large-v3-turbo"
          ? { cached: true, sizeBytes: 100 }
          : { cached: false, sizeBytes: 0 },
    }),
    createFakeMarkerStore(["p3.localVoiceModel.ready.whisper-large-v3-turbo.unspecified"]),
  );

  await Promise.all([store.refresh("moonshine-base"), store.refresh("whisper-large-v3-turbo")]);

  expect(store.getSnapshot("moonshine-base")).toEqual({ kind: "not-downloaded" });
  expect(store.getSnapshot("whisper-large-v3-turbo")).toEqual({ kind: "ready", sizeBytes: 100 });
});

it("keys the completion marker by backend variant, not just model id, so a different backend's marker never counts", async () => {
  // Finding: Whisper's cache weights differ by backend (q4f16 webgpu vs q8
  // wasm). A marker written for webgpu must not make a wasm-resolved status
  // report ready, and vice versa.
  const markers = createFakeMarkerStore([
    `p3.localVoiceModel.ready.whisper-large-v3-turbo.${webgpuVariant}`,
  ]);
  const store = new LocalModelStatusStore(
    createFakeClient({
      status: async () => ({ cached: true, sizeBytes: 500, backendVariant: wasmVariant }),
    }),
    markers,
  );

  await store.refresh("whisper-large-v3-turbo");
  expect(store.getSnapshot("whisper-large-v3-turbo")).toEqual({ kind: "not-downloaded" });
  expect(store.isReady("whisper-large-v3-turbo")).toBe(false);
});

it("reports ready once refresh resolves to the same backend variant that was downloaded", async () => {
  const markers = createFakeMarkerStore();
  const store = new LocalModelStatusStore(
    createFakeClient({
      download: async () => ({ sizeBytes: 500, backendVariant: wasmVariant }),
    }),
    markers,
  );

  await store.download("whisper-large-v3-turbo");
  expect(markers.getItem(`p3.localVoiceModel.ready.whisper-large-v3-turbo.${wasmVariant}`)).toBe(
    "1",
  );

  const freshStore = new LocalModelStatusStore(
    createFakeClient({
      status: async () => ({ cached: true, sizeBytes: 500, backendVariant: wasmVariant }),
    }),
    markers,
  );
  await freshStore.refresh("whisper-large-v3-turbo");
  expect(freshStore.getSnapshot("whisper-large-v3-turbo")).toEqual({
    kind: "ready",
    sizeBytes: 500,
  });
});

it("ignores a marker written under the old variant-less key format rather than migrating it", async () => {
  const markers = createFakeMarkerStore(["p3.localVoiceModel.ready.whisper-large-v3-turbo"]);
  const store = new LocalModelStatusStore(
    createFakeClient({
      status: async () => ({ cached: true, sizeBytes: 500, backendVariant: wasmVariant }),
    }),
    markers,
  );

  await store.refresh("whisper-large-v3-turbo");
  expect(store.getSnapshot("whisper-large-v3-turbo")).toEqual({ kind: "not-downloaded" });
});

it("clears every backend variant's marker on delete, even one downloaded under a different variant than currently resolved", async () => {
  const markers = createFakeMarkerStore([
    `p3.localVoiceModel.ready.whisper-large-v3-turbo.${webgpuVariant}`,
  ]);
  const store = new LocalModelStatusStore(
    createFakeClient({
      status: async () => ({ cached: true, sizeBytes: 500, backendVariant: webgpuVariant }),
      deleteModel: async () => ({ freedBytes: 500 }),
    }),
    markers,
  );
  await store.refresh("whisper-large-v3-turbo");
  expect(store.isReady("whisper-large-v3-turbo")).toBe(true);

  await store.delete("whisper-large-v3-turbo");
  expect(
    markers.getItem(`p3.localVoiceModel.ready.whisper-large-v3-turbo.${webgpuVariant}`),
  ).toBeNull();
  expect(
    markers.getItem(`p3.localVoiceModel.ready.whisper-large-v3-turbo.${wasmVariant}`),
  ).toBeNull();
});

it("reports ready using the wasm variant's marker when status() predicts webgpu but the completed download fell back to wasm", async () => {
  // Finding: a webgpu-init failure in a prior session fell back to wasm,
  // but status() still predicts webgpu since the adapter is still present.
  const markers = createFakeMarkerStore([
    `p3.localVoiceModel.ready.whisper-large-v3-turbo.${wasmVariant}`,
  ]);
  const store = new LocalModelStatusStore(
    createFakeClient({
      status: async () => ({ cached: true, sizeBytes: 500, backendVariant: webgpuVariant }),
    }),
    markers,
  );

  await store.refresh("whisper-large-v3-turbo");
  expect(store.getSnapshot("whisper-large-v3-turbo")).toEqual({ kind: "ready", sizeBytes: 500 });
  expect(store.isReady("whisper-large-v3-turbo")).toBe(true);
  // The still-valid wasm marker is left alone, not cleared as "stale".
  expect(markers.getItem(`p3.localVoiceModel.ready.whisper-large-v3-turbo.${wasmVariant}`)).toBe(
    "1",
  );
});

it("shares one in-flight status check across concurrent refresh() calls for the same model", async () => {
  let statusCalls = 0;
  const { promise, resolve } = Promise.withResolvers<{ cached: boolean; sizeBytes: number }>();
  const store = new LocalModelStatusStore(
    createFakeClient({
      status: async () => {
        statusCalls++;
        return promise;
      },
    }),
  );

  const first = store.refresh("moonshine-base");
  expect(store.getSnapshot("moonshine-base")).toEqual({ kind: "checking" });
  const second = store.refresh("moonshine-base");

  resolve({ cached: false, sizeBytes: 0 });
  await Promise.all([first, second]);

  expect(statusCalls).toBe(1);
  expect(store.getSnapshot("moonshine-base")).toEqual({ kind: "not-downloaded" });
});
