import { expect, it } from "vite-plus/test";
import { backendVariantKey } from "./deviceCapabilities";
import { LOCAL_VOICE_MODELS } from "./models";
import { buildPipelineWithFallback } from "./pipelineFallback";

const whisper = LOCAL_VOICE_MODELS["whisper-large-v3-turbo"];
const webgpuCapable = { webgpu: true, shaderF16: true };

it("builds the webgpu pipeline directly when initialization succeeds", async () => {
  const created: unknown[] = [];
  const loaded = await buildPipelineWithFallback(whisper, webgpuCapable, async (resolved) => {
    created.push(resolved);
    return "pipeline";
  });

  expect(created).toEqual([{ device: "webgpu", dtype: whisper.dtype.webgpu }]);
  expect(loaded).toEqual({
    pipeline: "pipeline",
    backendVariant: backendVariantKey({ device: "webgpu", dtype: whisper.dtype.webgpu }),
  });
});

it("falls back to a fresh wasm pipeline when the webgpu pipeline fails to initialize", async () => {
  const attempted: unknown[] = [];
  const loaded = await buildPipelineWithFallback(whisper, webgpuCapable, async (resolved) => {
    attempted.push(resolved);
    if (resolved.device === "webgpu") {
      throw new Error("Failed to create GPUDevice: resource allocation failed");
    }
    return "wasm-pipeline";
  });

  expect(attempted).toEqual([
    { device: "webgpu", dtype: whisper.dtype.webgpu },
    { device: "wasm", dtype: whisper.dtype.wasm },
  ]);
  expect(loaded).toEqual({
    pipeline: "wasm-pipeline",
    backendVariant: backendVariantKey({ device: "wasm", dtype: whisper.dtype.wasm }),
  });
});

it("propagates the error when both the webgpu attempt and its wasm fallback fail", async () => {
  await expect(
    buildPipelineWithFallback(whisper, webgpuCapable, async (resolved) => {
      throw new Error(`${resolved.device} init failed`);
    }),
  ).rejects.toThrow("wasm init failed");
});

it("never retries a resolution that is already wasm", async () => {
  const attempted: unknown[] = [];
  await expect(
    buildPipelineWithFallback(whisper, { webgpu: false, shaderF16: false }, async (resolved) => {
      attempted.push(resolved);
      throw new Error("wasm init failed");
    }),
  ).rejects.toThrow("wasm init failed");

  expect(attempted).toEqual([{ device: "wasm", dtype: whisper.dtype.wasm }]);
});
