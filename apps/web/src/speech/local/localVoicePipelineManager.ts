import type { ExowattLocalVoiceModel } from "@t3tools/contracts/settings";
import type { LoadedLocalVoicePipeline } from "./pipelineFallback";
import type { LocalVoiceModelDefinition } from "./models";

/** Thrown by `transcribe()` when the model is neither loaded/loading nor cached, so the caller never re-downloads it. */
export class LocalVoiceModelUnavailableError extends Error {}

export const LOCAL_VOICE_MODEL_DELETED_MESSAGE =
  "The local dictation model was deleted. Download it again in Settings \u203a General \u203a Dictation.";

export type LocalVoicePipelineManagerDeps<Pipeline> = {
  readonly buildPipeline: (
    model: LocalVoiceModelDefinition,
    reportProgress: boolean,
    requestId: number,
  ) => Promise<LoadedLocalVoicePipeline<Pipeline>>;
  /** Whether `model`'s weights are already present (Cache Storage), without building anything. */
  readonly hasCachedWeights: (model: LocalVoiceModelDefinition) => Promise<boolean>;
  readonly disposePipeline: (pipeline: Pipeline) => Promise<void>;
};

/**
 * Owns in-memory pipeline state across a worker's concurrent
 * download/transcribe/delete requests: one shared build per model, only
 * the current model's pipeline kept resident, and `delete()` waits out
 * every in-flight load and transcribe before disposing.
 */
export class LocalVoicePipelineManager<Pipeline> {
  private readonly deps: LocalVoicePipelineManagerDeps<Pipeline>;
  private readonly loaded = new Map<ExowattLocalVoiceModel, LoadedLocalVoicePipeline<Pipeline>>();
  private readonly loading = new Map<
    ExowattLocalVoiceModel,
    Promise<LoadedLocalVoicePipeline<Pipeline>>
  >();
  // The whole `transcribe()` operation (including its own `ensure()` call),
  // registered before any await, so a concurrent `delete()` always sees it.
  private readonly activeTranscribes = new Map<ExowattLocalVoiceModel, Set<Promise<unknown>>>();
  // Serializes the actual `run(pipeline)` call per model: a shared ONNX
  // session must not run two inferences at once (e.g. a cancelled recording
  // whose cleanup raced ahead of draining its own pending pass), so each
  // call's pipeline invocation waits for the previous one to settle first.
  private readonly runQueues = new Map<ExowattLocalVoiceModel, Promise<unknown>>();

  constructor(deps: LocalVoicePipelineManagerDeps<Pipeline>) {
    this.deps = deps;
  }

  /** Only the current model's pipeline stays resident; an in-flight transcribe for `id` is let through before disposal. */
  private async disposeOthers(keep: ExowattLocalVoiceModel): Promise<void> {
    const others = [...this.loaded.entries()].filter(([id]) => id !== keep);
    for (const [id, loaded] of others) {
      this.loaded.delete(id);
      this.loading.delete(id);
      this.runQueues.delete(id);
      const pending = this.activeTranscribes.get(id);
      if (pending && pending.size > 0) {
        await Promise.allSettled(pending);
      }
      await this.deps.disposePipeline(loaded.pipeline).catch(() => undefined);
    }
  }

  /**
   * One build per model, shared by every concurrent `download`/`transcribe`
   * caller for it. A failed build is evicted so the next call can retry.
   */
  async ensure(
    model: LocalVoiceModelDefinition,
    reportProgress: boolean,
    requestId: number,
  ): Promise<LoadedLocalVoicePipeline<Pipeline>> {
    const existing = this.loaded.get(model.id);
    if (existing) return existing;

    const existingLoad = this.loading.get(model.id);
    if (existingLoad) return existingLoad;

    const load = this.deps.buildPipeline(model, reportProgress, requestId);
    this.loading.set(model.id, load);
    try {
      const loaded = await load;
      this.loaded.set(model.id, loaded);
      await this.disposeOthers(model.id);
      return loaded;
    } catch (error) {
      this.loading.delete(model.id);
      throw error;
    }
  }

  /**
   * Never triggers a download: when nothing is already loaded or loading
   * for `model`, it must already be cached, or this fails immediately with
   * `LocalVoiceModelUnavailableError` instead of silently fetching it again
   * (e.g. the model was deleted mid-recording, after it was prepared ready).
   */
  async transcribe<T>(
    model: LocalVoiceModelDefinition,
    requestId: number,
    run: (pipeline: Pipeline) => Promise<T>,
  ): Promise<T> {
    const operation = (async (): Promise<T> => {
      const alreadyLoadedOrLoading = this.loaded.has(model.id) || this.loading.has(model.id);
      if (!alreadyLoadedOrLoading && !(await this.deps.hasCachedWeights(model))) {
        throw new LocalVoiceModelUnavailableError(LOCAL_VOICE_MODEL_DELETED_MESSAGE);
      }
      const loaded = await this.ensure(model, false, requestId);
      const previousRun = this.runQueues.get(model.id) ?? Promise.resolve();
      const thisRun = previousRun.catch(() => undefined).then(() => run(loaded.pipeline));
      this.runQueues.set(
        model.id,
        thisRun.catch(() => undefined),
      );
      return thisRun;
    })();

    const set = this.activeTranscribes.get(model.id) ?? new Set<Promise<unknown>>();
    this.activeTranscribes.set(model.id, set);
    set.add(operation);
    try {
      return await operation;
    } finally {
      set.delete(operation);
    }
  }

  /**
   * Waits for any in-flight build and every in-flight `transcribe()` -
   * which may itself still be building - before disposing, so neither runs
   * against, nor re-registers, a pipeline this call is about to tear down.
   */
  async delete(model: LocalVoiceModelDefinition): Promise<void> {
    const pendingLoad = this.loading.get(model.id);
    if (pendingLoad) {
      await pendingLoad.catch(() => undefined);
    }
    const pendingTranscribes = this.activeTranscribes.get(model.id);
    if (pendingTranscribes && pendingTranscribes.size > 0) {
      await Promise.allSettled(pendingTranscribes);
    }
    const loaded = this.loaded.get(model.id);
    this.loaded.delete(model.id);
    this.loading.delete(model.id);
    this.runQueues.delete(model.id);
    if (loaded) {
      await this.deps.disposePipeline(loaded.pipeline).catch(() => undefined);
    }
  }
}
