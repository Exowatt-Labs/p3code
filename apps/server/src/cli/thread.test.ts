import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { resolveThreadCliModelSelection, type ThreadTools, waitForRun } from "./thread.ts";

const threadId = ThreadId.make("thread-1");
const runId = RunId.make("run-1");

/** Answers each tool call with the next scripted response for that tool. */
const scriptedTools = (script: Record<string, Array<unknown>>) => {
  const calls: Array<{ readonly tool: string; readonly args: unknown }> = [];
  const call = ((tool: string, args: unknown) => {
    calls.push({ tool, args });
    const next = script[tool]?.shift();
    return next === undefined ? Effect.die(`unscripted ${tool} call`) : Effect.succeed(next);
  }) as ThreadTools["call"];
  return { tools: { call } satisfies ThreadTools, calls };
};

it.effect("--wait follows the sent run to its continuation's terminal status", () =>
  Effect.gen(function* () {
    const continuation = RunId.make("run-2");
    const { tools, calls } = scriptedTools({
      t3_thread_wait: [
        { threadId, runId, status: "running", timedOut: true },
        { threadId, runId: continuation, status: "failed", timedOut: false },
      ],
      t3_thread_read: [{ thread: { pendingRequestCount: 0 } }],
    });

    const outcome = yield* waitForRun(tools, threadId, runId);

    assert.deepStrictEqual(outcome, { type: "ended", runId: continuation, status: "failed" });
    assert.deepStrictEqual(
      calls.filter((entry) => entry.tool === "t3_thread_wait").map((entry) => entry.args),
      [
        { threadId, runId, timeoutMs: 15_000 },
        { threadId, runId, timeoutMs: 15_000 },
      ],
    );
  }),
);

it.effect("--wait stops when the thread waits for an answer instead of polling forever", () =>
  Effect.gen(function* () {
    const { tools } = scriptedTools({
      t3_thread_wait: [
        { threadId, runId, status: "queued", timedOut: true },
        { threadId, runId, status: "queued", timedOut: true },
      ],
      t3_thread_read: [{ thread: { pendingRequestCount: 1 } }],
    });

    assert.deepStrictEqual(yield* waitForRun(tools, threadId, runId), { type: "needs_input" });
  }),
);

it.effect("--wait reports its run's result when a later run is the one waiting", () =>
  Effect.gen(function* () {
    const { tools } = scriptedTools({
      t3_thread_wait: [
        { threadId, runId, status: "running", timedOut: true },
        { threadId, runId, status: "completed", timedOut: false },
      ],
      t3_thread_read: [{ thread: { pendingRequestCount: 1 } }],
    });

    assert.deepStrictEqual(yield* waitForRun(tools, threadId, runId), {
      type: "ended",
      runId,
      status: "completed",
    });
  }),
);

// exowatt: `t3 thread start --thinking-level` checks the provider cache before launching.
it.layer(NodeServices.layer)("resolveThreadCliModelSelection", (it) => {
  const makeCache = Effect.fn("test.makeProviderCache")(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "p3-thread-cli-" });
    yield* fileSystem.writeFileString(
      path.join(root, "phi.json"),
      JSON.stringify({
        instanceId: "phi",
        driver: "phi",
        enabled: true,
        installed: true,
        models: [
          { slug: "default", capabilities: { optionDescriptors: [] } },
          {
            slug: "exowatt/fable",
            capabilities: {
              optionDescriptors: [
                { id: "thinkingLevel", options: [{ id: "medium" }, { id: "high" }, { id: "max" }] },
              ],
            },
          },
        ],
      }),
    );
    return root;
  });
  const failureDetail = <A, E extends { readonly message: string }, R>(
    effect: Effect.Effect<A, E, R>,
  ) =>
    effect.pipe(
      Effect.flip,
      Effect.map((error) => error.message),
    );

  it.effect("inherits the project default and overrides its thinking level", () =>
    Effect.gen(function* () {
      const selection = yield* resolveThreadCliModelSelection({
        cacheDir: yield* makeCache(),
        projectDefault: {
          instanceId: ProviderInstanceId.make("phi"),
          model: "exowatt/fable",
          options: [{ id: "thinkingLevel", value: "medium" }],
        },
        thinkingLevel: "high",
      });
      assert.deepStrictEqual(selection, {
        instanceId: ProviderInstanceId.make("phi"),
        model: "exowatt/fable",
        options: [{ id: "thinkingLevel", value: "high" }],
      });
    }).pipe(Effect.scoped),
  );

  it.effect("requires an explicit provider and model when the project has no default", () =>
    Effect.gen(function* () {
      const detail = yield* failureDetail(
        resolveThreadCliModelSelection({
          cacheDir: yield* makeCache(),
          projectDefault: null,
          thinkingLevel: "high",
        }),
      );
      assert.include(detail, "pass --provider and --model");
    }).pipe(Effect.scoped),
  );

  it.effect("rejects path-like provider instance ids before reading the cache", () =>
    Effect.gen(function* () {
      const detail = yield* failureDetail(
        resolveThreadCliModelSelection({
          cacheDir: yield* makeCache(),
          projectDefault: null,
          instanceId: "../../outside",
          model: "exowatt/fable",
          thinkingLevel: "high",
        }),
      );
      assert.include(detail, "Invalid provider instance id");
    }).pipe(Effect.scoped),
  );

  it.effect("rejects a thinking level not advertised by the selected model", () =>
    Effect.gen(function* () {
      const detail = yield* failureDetail(
        resolveThreadCliModelSelection({
          cacheDir: yield* makeCache(),
          projectDefault: null,
          instanceId: "phi",
          model: "exowatt/fable",
          thinkingLevel: "xhigh",
        }),
      );
      assert.include(detail, "does not support thinking level 'xhigh'");
    }).pipe(Effect.scoped),
  );
});
