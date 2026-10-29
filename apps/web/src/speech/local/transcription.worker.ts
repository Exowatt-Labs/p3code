/// <reference lib="webworker" />
// `@huggingface/transformers` is only imported inside `loadTransformers()` so
// it (and onnxruntime-web) stay a lazy chunk, not part of the initial bundle.
import type { ExowattLocalVoiceModel } from "@t3tools/contracts/settings";

import { detectLocalVoiceDeviceCapabilities, resolveLocalVoiceBackend } from "./deviceCapabilities";
import { localVoiceModelDefinition, type LocalVoiceModelDefinition } from "./models";
import { DownloadProgressAggregator, type TransformersProgressEvent } from "./progressAggregator";
import { ONNX_WASM_PATHS } from "./wasmAssets";
import type {
  LocalVoiceDeleteResult,
  LocalVoiceDownloadResult,
  LocalVoiceModelStatusResult,
  LocalVoiceWorkerRequest,
  LocalVoiceWorkerResponse,
} from "./workerProtocol";

const TRANSFORMERS_CACHE_NAME = "transformers-cache";

type TransformersModule = typeof import("@huggingface/transformers");
// The real return type of `pipeline("automatic-speech-recognition", ...)` is a
// union too large for `tsc` to represent (TS2590); narrow to the one call
// shape this worker uses instead of threading transformers.js' full types
// through a module that must stay outside the eagerly-typechecked surface.
// `dispose` is transformers.js' own pipeline teardown (frees the ORT session).
type AsrPipeline = ((audio: Float32Array) => Promise<{ text: string } | { text: string }[]>) & {
  dispose?: () => Promise<void>;
};

let transformersModulePromise: Promise<TransformersModule> | null = null;
const loadedPipelines = new Map<ExowattLocalVoiceModel, AsrPipeline>();
// Shared by concurrent `download`/`transcribe` requests for the same model so
// a pipeline is only ever built once; resolves to the same object that ends
// up in `loadedPipelines`.
const pipelineLoadPromises = new Map<ExowattLocalVoiceModel, Promise<AsrPipeline>>();
// In-flight `transcribe()` inference calls per model, so `handleDelete` can
// wait for them to settle instead of disposing a pipeline mid-inference.
const inflightTranscribes = new Map<ExowattLocalVoiceModel, Set<Promise<unknown>>>();

async function loadTransformers(): Promise<TransformersModule> {
  transformersModulePromise ??= import("@huggingface/transformers").then((transformers) => {
    const { env } = transformers;
    // Never read local files (there are none in a worker) and never let
    // onnxruntime-web reach for its jsDelivr CDN default: every wasm byte it
    // needs is one of our own bundled, same-origin assets.
    env.allowLocalModels = false;
    env.useBrowserCache = true;
    env.useCustomCache = false;
    env.useFSCache = false;
    if (env.backends.onnx.wasm) {
      env.backends.onnx.wasm.wasmPaths = { ...ONNX_WASM_PATHS };
    }
    return transformers;
  });
  return transformersModulePromise;
}

function post(message: LocalVoiceWorkerResponse): void {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Worker.postMessage has no targetOrigin param; that's window.postMessage only
  self.postMessage(message);
}

function toProgressEvent(data: unknown): TransformersProgressEvent | null {
  if (typeof data !== "object" || data === null || !("status" in data) || !("file" in data)) {
    return null;
  }
  const status = (data as { status: unknown }).status;
  const file = (data as { file: unknown }).file;
  if (typeof file !== "string") return null;
  if (status === "initiate" || status === "download" || status === "done") {
    return { status, file };
  }
  if (
    status === "progress" &&
    "loaded" in data &&
    "total" in data &&
    typeof (data as { loaded: unknown }).loaded === "number" &&
    typeof (data as { total: unknown }).total === "number"
  ) {
    return {
      status: "progress",
      file,
      loaded: (data as { loaded: number }).loaded,
      total: (data as { total: number }).total,
    };
  }
  return null;
}

/** Only the current model's pipeline stays resident; an in-flight load for `model.id` is never disposed. */
async function disposeOtherPipelines(keep: ExowattLocalVoiceModel): Promise<void> {
  const others = [...loadedPipelines.entries()].filter(([id]) => id !== keep);
  for (const [id, pipeline] of others) {
    loadedPipelines.delete(id);
    pipelineLoadPromises.delete(id);
    const pendingInference = inflightTranscribes.get(id);
    if (pendingInference && pendingInference.size > 0) {
      await Promise.allSettled([...pendingInference]);
    }
    try {
      await pipeline.dispose?.();
    } catch {
      // Best-effort: a pipeline that fails to dispose is still dropped from the map.
    }
  }
}

async function buildPipeline(
  requestId: number,
  model: LocalVoiceModelDefinition,
  reportProgress: boolean,
): Promise<AsrPipeline> {
  const transformers = await loadTransformers();
  const capabilities = await detectLocalVoiceDeviceCapabilities();
  const { device, dtype } = resolveLocalVoiceBackend(model, capabilities);
  const aggregator = new DownloadProgressAggregator();

  const progressCallback = (data: unknown) => {
    const event = toProgressEvent(data);
    if (!event) return;
    post({ id: requestId, type: "download-progress", progress: aggregator.update(event) });
  };
  return (await transformers.pipeline("automatic-speech-recognition", model.repo, {
    device,
    dtype: dtype as never,
    ...(reportProgress ? { progress_callback: progressCallback } : {}),
  })) as unknown as AsrPipeline;
}

/**
 * One pipeline load per model, shared by every concurrent `download`/
 * `transcribe` request for it (finding 6: two concurrent callers must not
 * each build their own ORT session). A failed load is evicted so the next
 * request can retry.
 */
async function ensurePipeline(
  requestId: number,
  model: LocalVoiceModelDefinition,
  reportProgress: boolean,
): Promise<AsrPipeline> {
  const existing = loadedPipelines.get(model.id);
  if (existing) return existing;

  const existingLoad = pipelineLoadPromises.get(model.id);
  if (existingLoad) return existingLoad;

  const load = buildPipeline(requestId, model, reportProgress);
  pipelineLoadPromises.set(model.id, load);
  try {
    const asrPipeline = await load;
    loadedPipelines.set(model.id, asrPipeline);
    await disposeOtherPipelines(model.id);
    return asrPipeline;
  } catch (error) {
    pipelineLoadPromises.delete(model.id);
    throw error;
  }
}

async function repoCacheEntries(
  repo: string,
): Promise<readonly { request: Request; size: number }[]> {
  if (typeof caches === "undefined") return [];
  const cache = await caches.open(TRANSFORMERS_CACHE_NAME);
  const keys = await cache.keys();
  // A plain `url.includes(repo)` also matches an unrelated repo whose name is
  // a substring of this one (e.g. "whisper-large-v3" inside
  // "whisper-large-v3-turbo"); Hugging Face Hub URLs always put the repo id
  // right before `/resolve/`, so anchor on that instead.
  const resolvePathSegment = `/${repo}/resolve/`;
  const matching = keys.filter((request) => request.url.includes(resolvePathSegment));
  const entries = await Promise.all(
    matching.map(async (request) => {
      const response = await cache.match(request);
      const blob = await response?.blob();
      return { request, size: blob?.size ?? 0 };
    }),
  );
  return entries;
}

async function handleStatus(
  model: LocalVoiceModelDefinition,
): Promise<LocalVoiceModelStatusResult> {
  const entries = await repoCacheEntries(model.repo);
  const sizeBytes = entries.reduce((total, entry) => total + entry.size, 0);
  return { cached: entries.length > 0, sizeBytes };
}

async function handleDownload(
  requestId: number,
  model: LocalVoiceModelDefinition,
): Promise<LocalVoiceDownloadResult> {
  await ensurePipeline(requestId, model, true);
  const entries = await repoCacheEntries(model.repo);
  return { sizeBytes: entries.reduce((total, entry) => total + entry.size, 0) };
}

async function handleTranscribe(
  requestId: number,
  model: LocalVoiceModelDefinition,
  sampleRate: number,
  audio: Float32Array,
): Promise<string> {
  if (sampleRate !== 16_000) {
    throw new Error(`Local transcription expects 16 kHz audio, received ${String(sampleRate)} Hz.`);
  }
  const asrPipeline = await ensurePipeline(requestId, model, false);
  const inflight = inflightTranscribes.get(model.id) ?? new Set();
  inflightTranscribes.set(model.id, inflight);
  const inference = asrPipeline(audio);
  inflight.add(inference);
  try {
    const output = await inference;
    const result = Array.isArray(output) ? output[0] : output;
    const text = result && typeof result === "object" && "text" in result ? result.text : "";
    return typeof text === "string" ? text : "";
  } finally {
    inflight.delete(inference);
  }
}

async function handleDelete(model: LocalVoiceModelDefinition): Promise<LocalVoiceDeleteResult> {
  // A transcribe (or download) for this exact model may be in flight. Let it
  // finish loading rather than deleting out from under it; the pipeline is
  // disposed right after instead of racing its construction.
  const pendingLoad = pipelineLoadPromises.get(model.id);
  if (pendingLoad) {
    await pendingLoad.catch(() => undefined);
  }
  const pendingInference = inflightTranscribes.get(model.id);
  if (pendingInference && pendingInference.size > 0) {
    await Promise.allSettled([...pendingInference]);
  }
  const pipeline = loadedPipelines.get(model.id);
  loadedPipelines.delete(model.id);
  pipelineLoadPromises.delete(model.id);
  if (pipeline) {
    try {
      await pipeline.dispose?.();
    } catch {
      // Best-effort: deletion proceeds even if the in-memory session failed to tear down cleanly.
    }
  }
  if (typeof caches === "undefined") return { freedBytes: 0 };
  const entries = await repoCacheEntries(model.repo);
  const cache = await caches.open(TRANSFORMERS_CACHE_NAME);
  await Promise.all(entries.map((entry) => cache.delete(entry.request)));
  return { freedBytes: entries.reduce((total, entry) => total + entry.size, 0) };
}

self.addEventListener("message", (event: MessageEvent<LocalVoiceWorkerRequest>) => {
  const request = event.data;
  const model = localVoiceModelDefinition(request.modelId);
  void (async () => {
    try {
      switch (request.type) {
        case "status":
          post({ id: request.id, type: "status-result", result: await handleStatus(model) });
          return;
        case "download":
          post({
            id: request.id,
            type: "download-result",
            result: await handleDownload(request.id, model),
          });
          return;
        case "transcribe":
          post({
            id: request.id,
            type: "transcribe-result",
            text: await handleTranscribe(request.id, model, request.sampleRate, request.audio),
          });
          return;
        case "delete":
          post({ id: request.id, type: "delete-result", result: await handleDelete(model) });
          return;
      }
    } catch (error) {
      post({
        id: request.id,
        type: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  })();
});
