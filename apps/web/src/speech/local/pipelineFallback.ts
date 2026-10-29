import {
  backendVariantKey,
  resolveLocalVoiceBackend,
  type LocalVoiceDeviceCapabilities,
  type ResolvedLocalVoiceBackend,
} from "./deviceCapabilities";
import type { LocalVoiceModelDefinition } from "./models";

export type LoadedLocalVoicePipeline<Pipeline> = {
  readonly pipeline: Pipeline;
  readonly backendVariant: string;
};

/**
 * An adapter can be present and still fail to initialize (driver/resource
 * failure); that failure retries once with a fresh wasm pipeline instead of
 * propagating. An already-wasm resolution never retries itself.
 */
export async function buildPipelineWithFallback<Pipeline>(
  model: LocalVoiceModelDefinition,
  capabilities: LocalVoiceDeviceCapabilities,
  createPipeline: (resolved: ResolvedLocalVoiceBackend) => Promise<Pipeline>,
): Promise<LoadedLocalVoicePipeline<Pipeline>> {
  const resolved = resolveLocalVoiceBackend(model, capabilities);
  if (resolved.device === "wasm") {
    return {
      pipeline: await createPipeline(resolved),
      backendVariant: backendVariantKey(resolved),
    };
  }
  try {
    return {
      pipeline: await createPipeline(resolved),
      backendVariant: backendVariantKey(resolved),
    };
  } catch {
    const fallback: ResolvedLocalVoiceBackend = { device: "wasm", dtype: model.dtype.wasm };
    return {
      pipeline: await createPipeline(fallback),
      backendVariant: backendVariantKey(fallback),
    };
  }
}
