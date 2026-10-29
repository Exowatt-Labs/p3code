/// <reference lib="webworker" />
// This file is the Web Worker entry point (see `localTranscriptionClient.ts`).
// `@huggingface/transformers` is only imported inside `loadTransformers()`, so
// it - and onnxruntime-web - become a chunk Vite only loads once a user
// actually turns local transcription on, never on first page load.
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
type AsrPipeline = (audio: Float32Array) => Promise<{ text: string } | { text: string }[]>;

let transformersModulePromise: Promise<TransformersModule> | null = null;
const loadedPipelines = new Map<ExowattLocalVoiceModel, AsrPipeline>();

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

async function ensurePipeline(
  requestId: number,
  model: LocalVoiceModelDefinition,
  reportProgress: boolean,
): Promise<AsrPipeline> {
  const existing = loadedPipelines.get(model.id);
  if (existing) return existing;

  const transformers = await loadTransformers();
  const capabilities = await detectLocalVoiceDeviceCapabilities();
  const { device, dtype } = resolveLocalVoiceBackend(model, capabilities);
  const aggregator = new DownloadProgressAggregator();

  const progressCallback = (data: unknown) => {
    const event = toProgressEvent(data);
    if (!event) return;
    post({ id: requestId, type: "download-progress", progress: aggregator.update(event) });
  };
  const asrPipeline = (await transformers.pipeline("automatic-speech-recognition", model.repo, {
    device,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see AsrPipeline's note above
    dtype: dtype as any,
    ...(reportProgress ? { progress_callback: progressCallback } : {}),
  })) as unknown as AsrPipeline;
  loadedPipelines.set(model.id, asrPipeline);
  return asrPipeline;
}

async function repoCacheEntries(
  repo: string,
): Promise<readonly { request: Request; size: number }[]> {
  if (typeof caches === "undefined") return [];
  const cache = await caches.open(TRANSFORMERS_CACHE_NAME);
  const keys = await cache.keys();
  const matching = keys.filter((request) => request.url.includes(repo));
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
  const output = await asrPipeline(audio);
  const result = Array.isArray(output) ? output[0] : output;
  const text = result && typeof result === "object" && "text" in result ? result.text : "";
  return typeof text === "string" ? text : "";
}

async function handleDelete(model: LocalVoiceModelDefinition): Promise<LocalVoiceDeleteResult> {
  loadedPipelines.delete(model.id);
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
