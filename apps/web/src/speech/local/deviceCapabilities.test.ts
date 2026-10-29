import { expect, it } from "vite-plus/test";
import { detectLocalVoiceDeviceCapabilities, resolveLocalVoiceBackend } from "./deviceCapabilities";
import { LOCAL_VOICE_MODELS } from "./models";

const moonshine = LOCAL_VOICE_MODELS["moonshine-base"];
const whisper = LOCAL_VOICE_MODELS["whisper-large-v3-turbo"];

it("prefers webgpu when available and the model does not need shader-f16", () => {
  const resolved = resolveLocalVoiceBackend(moonshine, { webgpu: true, shaderF16: false });
  expect(resolved).toEqual({ device: "webgpu", dtype: moonshine.dtype.webgpu });
});

it("falls back to wasm when webgpu is unavailable", () => {
  const resolved = resolveLocalVoiceBackend(moonshine, { webgpu: false, shaderF16: false });
  expect(resolved).toEqual({ device: "wasm", dtype: moonshine.dtype.wasm });
});

it("falls back to wasm for an f16 model when the adapter lacks shader-f16", () => {
  const resolved = resolveLocalVoiceBackend(whisper, { webgpu: true, shaderF16: false });
  expect(resolved).toEqual({ device: "wasm", dtype: whisper.dtype.wasm });
});

it("uses webgpu for an f16 model when the adapter reports shader-f16", () => {
  const resolved = resolveLocalVoiceBackend(whisper, { webgpu: true, shaderF16: true });
  expect(resolved).toEqual({ device: "webgpu", dtype: whisper.dtype.webgpu });
});

it("detects no webgpu when navigator.gpu is absent", async () => {
  const capabilities = await detectLocalVoiceDeviceCapabilities({});
  expect(capabilities).toEqual({ webgpu: false, shaderF16: false });
});

it("detects no webgpu when requestAdapter resolves to null", async () => {
  const capabilities = await detectLocalVoiceDeviceCapabilities({
    gpu: { requestAdapter: async () => null },
  });
  expect(capabilities).toEqual({ webgpu: false, shaderF16: false });
});

it("reads the shader-f16 feature off a real adapter", async () => {
  const capabilities = await detectLocalVoiceDeviceCapabilities({
    gpu: {
      requestAdapter: async () => ({
        features: { has: (feature: string) => feature === "shader-f16" },
      }),
    },
  });
  expect(capabilities).toEqual({ webgpu: true, shaderF16: true });
});

it("treats a thrown requestAdapter as no webgpu rather than crashing", async () => {
  const capabilities = await detectLocalVoiceDeviceCapabilities({
    gpu: {
      requestAdapter: async () => {
        throw new Error("boom");
      },
    },
  });
  expect(capabilities).toEqual({ webgpu: false, shaderF16: false });
});
