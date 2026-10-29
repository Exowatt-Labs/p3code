import type { LocalVoiceModelDefinition, LocalVoiceModelDtypeConfig } from "./models";

export type LocalVoiceDeviceBackend = "webgpu" | "wasm";

export type LocalVoiceDeviceCapabilities = {
  readonly webgpu: boolean;
  readonly shaderF16: boolean;
};

export type ResolvedLocalVoiceBackend = {
  readonly device: LocalVoiceDeviceBackend;
  readonly dtype: LocalVoiceModelDtypeConfig;
};

/**
 * WebGPU first, but only when the adapter exists and (if the model's webgpu
 * dtype needs it) the adapter reports `shader-f16`. Otherwise a fresh `wasm`
 * pipeline is built instead, never a half-initialized `webgpu` one.
 */
export function resolveLocalVoiceBackend(
  model: LocalVoiceModelDefinition,
  capabilities: LocalVoiceDeviceCapabilities,
): ResolvedLocalVoiceBackend {
  const canUseWebgpu =
    capabilities.webgpu && (!model.requiresShaderF16ForWebgpu || capabilities.shaderF16);
  if (canUseWebgpu) {
    return { device: "webgpu", dtype: model.dtype.webgpu };
  }
  return { device: "wasm", dtype: model.dtype.wasm };
}

/**
 * Identifies which weights a resolved backend actually needs (e.g. Whisper's
 * `q4f16` webgpu dtype vs its `q8` wasm dtype), so a completion marker
 * recorded for one backend is never mistaken for another's readiness.
 */
export function backendVariantKey(resolved: ResolvedLocalVoiceBackend): string {
  const dtypeKey = Object.entries(resolved.dtype)
    .map(([key, value]) => `${key}=${value}`)
    .join(",");
  return `${resolved.device}:${dtypeKey}`;
}

type NavigatorWithGpu = {
  readonly gpu?: {
    requestAdapter(): Promise<{
      readonly features: { has(feature: string): boolean };
    } | null>;
  };
};

/** Probes the real browser GPU adapter. Pass a fake `navigator`-shaped object in tests. */
export async function detectLocalVoiceDeviceCapabilities(
  nav: NavigatorWithGpu = typeof navigator === "undefined" ? {} : navigator,
): Promise<LocalVoiceDeviceCapabilities> {
  if (!nav.gpu) return { webgpu: false, shaderF16: false };
  try {
    const adapter = await nav.gpu.requestAdapter();
    if (!adapter) return { webgpu: false, shaderF16: false };
    return { webgpu: true, shaderF16: adapter.features.has("shader-f16") };
  } catch {
    return { webgpu: false, shaderF16: false };
  }
}
