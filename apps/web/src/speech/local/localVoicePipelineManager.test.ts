import { expect, it } from "vite-plus/test";
import {
  LocalVoiceModelUnavailableError,
  LocalVoicePipelineManager,
  LOCAL_VOICE_MODEL_DELETED_MESSAGE,
  type LocalVoicePipelineManagerDeps,
} from "./localVoicePipelineManager";
import { LOCAL_VOICE_MODELS } from "./models";

const moonshine = LOCAL_VOICE_MODELS["moonshine-base"];
const whisper = LOCAL_VOICE_MODELS["whisper-large-v3-turbo"];

function createDeps(
  overrides: Partial<LocalVoicePipelineManagerDeps<string>> = {},
): LocalVoicePipelineManagerDeps<string> {
  return {
    buildPipeline: async () => ({ pipeline: "pipeline", backendVariant: "wasm:test" }),
    hasCachedWeights: async () => true,
    disposePipeline: async () => undefined,
    ...overrides,
  };
}

it("shares one pipeline build across concurrent ensure() calls for the same model", async () => {
  let buildCalls = 0;
  const { promise, resolve } = Promise.withResolvers<{
    pipeline: string;
    backendVariant: string;
  }>();
  const manager = new LocalVoicePipelineManager<string>(
    createDeps({
      buildPipeline: async () => {
        buildCalls++;
        return promise;
      },
    }),
  );

  const first = manager.ensure(moonshine, false, 1);
  const second = manager.ensure(moonshine, false, 2);
  resolve({ pipeline: "pipeline", backendVariant: "wasm:test" });
  await Promise.all([first, second]);

  expect(buildCalls).toBe(1);
});

it("keeps only the current model's pipeline resident, disposing the previous one once the new one finishes loading", async () => {
  const disposed: string[] = [];
  const manager = new LocalVoicePipelineManager<string>(
    createDeps({
      buildPipeline: async (model) => ({
        pipeline: `pipeline-${model.id}`,
        backendVariant: "wasm:test",
      }),
      disposePipeline: async (pipeline) => void disposed.push(pipeline),
    }),
  );

  await manager.ensure(moonshine, false, 1);
  expect(disposed).toEqual([]);

  await manager.ensure(whisper, false, 2);
  expect(disposed).toEqual(["pipeline-moonshine-base"]);
});

it("delete() waits for an in-flight transcribe's still-loading pipeline before disposing it", async () => {
  // Finding: deletion must not race a post-reload transcription whose
  // pipeline build is still in flight - it must wait for the *whole*
  // transcribe operation, not just the raw build promise.
  const events: string[] = [];
  const { promise: buildPromise, resolve: resolveBuild } = Promise.withResolvers<{
    pipeline: string;
    backendVariant: string;
  }>();
  const { promise: runPromise, resolve: resolveRun } = Promise.withResolvers<string>();

  const manager = new LocalVoicePipelineManager<string>(
    createDeps({
      buildPipeline: async () => {
        events.push("build-start");
        return buildPromise;
      },
      disposePipeline: async (pipeline) => void events.push(`dispose:${pipeline}`),
    }),
  );

  const transcribing = manager.transcribe(moonshine, 1, async (pipeline) => {
    events.push(`run-start:${pipeline}`);
    return runPromise;
  });
  // Delete races in before the build has even started.
  const deleting = manager.delete(moonshine);

  // Resolving both up front (the order the fix's own await chain enforces,
  // not this test, is what proves the invariant: `dispose` can only ever
  // run after the operation that produced `events` settles).
  resolveBuild({ pipeline: "pipeline-1", backendVariant: "wasm:test" });
  resolveRun("ok");
  await expect(transcribing).resolves.toBe("ok");
  await deleting;

  expect(events).toEqual(["build-start", "run-start:pipeline-1", "dispose:pipeline-1"]);
});

it("delete() waits for an in-flight ensure() (download) before disposing", async () => {
  const events: string[] = [];
  const { promise, resolve } = Promise.withResolvers<{
    pipeline: string;
    backendVariant: string;
  }>();
  const manager = new LocalVoicePipelineManager<string>(
    createDeps({
      buildPipeline: async () => {
        events.push("build-start");
        return promise;
      },
      disposePipeline: async (pipeline) => void events.push(`dispose:${pipeline}`),
    }),
  );

  const downloading = manager.ensure(moonshine, true, 1);
  const deleting = manager.delete(moonshine);

  resolve({ pipeline: "pipeline-1", backendVariant: "wasm:test" });
  await downloading;
  await deleting;

  expect(events).toEqual(["build-start", "dispose:pipeline-1"]);
});

it("transcribe() fails without downloading when the model isn't loaded, loading, or cached", async () => {
  let buildCalls = 0;
  const manager = new LocalVoicePipelineManager<string>(
    createDeps({
      buildPipeline: async () => {
        buildCalls++;
        return { pipeline: "pipeline", backendVariant: "wasm:test" };
      },
      hasCachedWeights: async () => false,
    }),
  );

  await expect(manager.transcribe(moonshine, 1, async () => "text")).rejects.toThrow(
    LOCAL_VOICE_MODEL_DELETED_MESSAGE,
  );
  await expect(manager.transcribe(moonshine, 1, async () => "text")).rejects.toBeInstanceOf(
    LocalVoiceModelUnavailableError,
  );
  expect(buildCalls).toBe(0);
});

it("transcribe() uses an already-loaded pipeline without re-checking the cache", async () => {
  let cacheChecks = 0;
  const manager = new LocalVoicePipelineManager<string>(
    createDeps({
      hasCachedWeights: async () => {
        cacheChecks++;
        return true;
      },
    }),
  );

  await manager.ensure(moonshine, true, 1);
  expect(cacheChecks).toBe(0);

  const text = await manager.transcribe(moonshine, 2, async (pipeline) => `text:${pipeline}`);
  expect(text).toBe("text:pipeline");
  expect(cacheChecks).toBe(0);
});

it("serializes two concurrent transcribe() calls for the same model so their pipeline calls never overlap", async () => {
  // Re-review finding: a cancelled recording's cleanup can race ahead of
  // draining its own pending pass, letting a second recording start a new
  // transcribe() while the first's is still running. The pipeline itself
  // (e.g. a shared ONNX session) must never see two calls at once regardless.
  const events: string[] = [];
  const manager = new LocalVoicePipelineManager<string>(createDeps());
  const { promise: firstRunPromise, resolve: resolveFirstRun } = Promise.withResolvers<string>();

  const first = manager.transcribe(moonshine, 1, async (pipeline) => {
    events.push(`first-start:${pipeline}`);
    const result = await firstRunPromise;
    events.push("first-end");
    return result;
  });
  const second = manager.transcribe(moonshine, 2, async (pipeline) => {
    events.push(`second-start:${pipeline}`);
    return "second result";
  });

  // Resolving both up front (as in the delete() test above): the order the
  // fix's own queue enforces, not this test, is what proves serialization -
  // the second call's pipeline invocation can only start once the first's
  // own `run()` has settled, never while it's still pending.
  resolveFirstRun("first result");
  await expect(first).resolves.toBe("first result");
  await expect(second).resolves.toBe("second result");

  expect(events).toEqual(["first-start:pipeline", "first-end", "second-start:pipeline"]);
});

it("keeps serializing a model's later transcribe() calls even after an earlier one fails", async () => {
  const events: string[] = [];
  const manager = new LocalVoicePipelineManager<string>(createDeps());

  const failing = manager.transcribe(moonshine, 1, async () => {
    events.push("first");
    throw new Error("pipeline crashed");
  });
  const second = manager.transcribe(moonshine, 2, async () => {
    events.push("second");
    return "ok";
  });

  await expect(failing).rejects.toThrow("pipeline crashed");
  await expect(second).resolves.toBe("ok");
  expect(events).toEqual(["first", "second"]);
});

it("delete() disposes immediately when nothing is in flight", async () => {
  const disposed: string[] = [];
  const manager = new LocalVoicePipelineManager<string>(
    createDeps({ disposePipeline: async (pipeline) => void disposed.push(pipeline) }),
  );

  await manager.ensure(moonshine, false, 1);
  await manager.delete(moonshine);

  expect(disposed).toEqual(["pipeline"]);
});
