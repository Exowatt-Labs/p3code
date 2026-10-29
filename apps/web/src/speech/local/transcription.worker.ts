/// <reference lib="webworker" />
// `@huggingface/transformers` is only imported inside `loadTransformers()` so
// it (and onnxruntime-web) stay a lazy chunk, not part of the initial bundle.
import {
  backendVariantKey,
  detectLocalVoiceDeviceCapabilities,
  resolveLocalVoiceBackend,
} from "./deviceCapabilities";
import { createLazyLoader } from "./lazyModuleLoader";
import {
  LocalVoiceModelUnavailableError,
  LocalVoicePipelineManager,
} from "./localVoicePipelineManager";
import {
  asrPipelineOptions,
  localVoiceModelDefinition,
  type LocalVoiceModelDefinition,
} from "./models";
import { buildPipelineWithFallback, type LoadedLocalVoicePipeline } from "./pipelineFallback";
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
// The real return type of `pipeline(...)` is a union too large for `tsc`
// (TS2590); narrow to this worker's one call shape. `dispose` is
// transformers.js' own pipeline teardown (frees the ORT session).
type AsrPipeline = ((
  audio: Float32Array,
  options?: Record<string, unknown>,
) => Promise<{ text: string } | { text: string }[]>) & {
  dispose?: () => Promise<void>;
};

type LoadedPipeline = LoadedLocalVoicePipeline<AsrPipeline>;

const loadTransformers = createLazyLoader<TransformersModule>(async () => {
  const transformers = await import("@huggingface/transformers");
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

const pipelineManager = new LocalVoicePipelineManager<AsrPipeline>({
  buildPipeline: (model, reportProgress, requestId) =>
    buildPipeline(requestId, model, reportProgress),
  hasCachedWeights: async (model) => (await repoCacheEntries(model.repo)).length > 0,
  disposePipeline: async (pipeline) => {
    try {
      await pipeline.dispose?.();
    } catch {
      // Best-effort: a pipeline that fails to dispose is still dropped from the map.
    }
  },
});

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

async function buildPipeline(
  requestId: number,
  model: LocalVoiceModelDefinition,
  reportProgress: boolean,
): Promise<LoadedPipeline> {
  const transformers = await loadTransformers();
  const capabilities = await detectLocalVoiceDeviceCapabilities();
  const aggregator = new DownloadProgressAggregator();

  const progressCallback = (data: unknown) => {
    const event = toProgressEvent(data);
    if (!event) return;
    post({ id: requestId, type: "download-progress", progress: aggregator.update(event) });
  };
  return buildPipelineWithFallback(model, capabilities, async ({ device, dtype }) => {
    return (await transformers.pipeline("automatic-speech-recognition", model.repo, {
      device,
      dtype: dtype as never,
      ...(reportProgress ? { progress_callback: progressCallback } : {}),
    })) as unknown as AsrPipeline;
  });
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
  // Predicted from capability detection alone, so a past webgpu-init
  // failure that fell back to wasm goes unseen here; `LocalModelStatusStore`
  // also checks the wasm variant's marker to cover that.
  const capabilities = await detectLocalVoiceDeviceCapabilities();
  const backendVariant = backendVariantKey(resolveLocalVoiceBackend(model, capabilities));
  return { cached: entries.length > 0, sizeBytes, backendVariant };
}

async function handleDownload(
  requestId: number,
  model: LocalVoiceModelDefinition,
): Promise<LocalVoiceDownloadResult> {
  const loaded = await pipelineManager.ensure(model, true, requestId);
  const entries = await repoCacheEntries(model.repo);
  return {
    sizeBytes: entries.reduce((total, entry) => total + entry.size, 0),
    backendVariant: loaded.backendVariant,
  };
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
  return pipelineManager.transcribe(model, requestId, async (pipeline) => {
    const output = await pipeline(audio, asrPipelineOptions(model));
    const result = Array.isArray(output) ? output[0] : output;
    const text = result && typeof result === "object" && "text" in result ? result.text : "";
    return typeof text === "string" ? text : "";
  });
}

async function handleDelete(model: LocalVoiceModelDefinition): Promise<LocalVoiceDeleteResult> {
  // A transcribe (or download) for this exact model may be in flight. Let it
  // finish (loading and running) rather than deleting out from under it; the
  // pipeline is disposed right after instead of racing its construction.
  await pipelineManager.delete(model);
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
        ...(error instanceof LocalVoiceModelUnavailableError
          ? { code: "model-unavailable" as const }
          : {}),
      });
    }
  })();
});
