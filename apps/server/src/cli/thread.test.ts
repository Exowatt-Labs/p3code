<<<<<<< HEAD
import { assert, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { type ThreadTools, waitForRun } from "./thread.ts";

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
||||||| b72740852f
=======
// @effect-diagnostics nodeBuiltinImport:off - fixtures exercise the CLI cache boundary.
// @effect-diagnostics preferSchemaOverJson:off - the fixtures write raw provider cache files.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { ProviderInstanceId } from "@t3tools/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { dispatchThreadStart, resolveThreadCliModelSelection } from "./thread.ts";

const roots = new Set<string>();

function makeCache() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "p3-thread-cli-"));
  roots.add(root);
  NodeFS.writeFileSync(
    NodePath.join(root, "phi.json"),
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
              {
                id: "thinkingLevel",
                options: [{ id: "medium" }, { id: "high" }, { id: "max" }],
              },
            ],
          },
        },
      ],
    }),
  );
  return root;
}

afterEach(() => {
  for (const root of roots) NodeFS.rmSync(root, { recursive: true, force: true });
  roots.clear();
});

describe("dispatchThreadStart", () => {
  const selection = {
    instanceId: ProviderInstanceId.make("phi"),
    model: "exowatt/fable",
    options: [{ id: "thinkingLevel", value: "high" }] as const,
  };

  it("launches through thread_create and waits for the first run to start", async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const statuses = [
      { state: "idle", lastError: null, latestRun: { runId: "run-1", startedAt: null } },
      {
        state: "running",
        lastError: null,
        latestRun: { runId: "run-1", startedAt: "2026-09-04T00:00:01.000Z" },
      },
    ];
    const result = await dispatchThreadStart({
      projectId: "project-1",
      title: "Resume work",
      message: "continue",
      worktreePath: "/tmp/worktree",
      modelSelection: selection,
      pollMs: 0,
      call: async (name, args) => {
        calls.push({ name, args });
        if (name === "thread_create") {
          return { threadId: "thread-1", title: "Resume work", messageId: "m", runId: "run-1" };
        }
        return statuses.shift();
      },
    });

    expect(calls.map((call) => call.name)).toEqual([
      "thread_create",
      "thread_status",
      "thread_status",
    ]);
    expect(calls[0]?.args).toEqual({
      projectId: "project-1",
      text: "continue",
      modelSelection: selection,
      title: "Resume work",
      worktreePath: "/tmp/worktree",
    });
    expect(result).toMatchObject({ threadId: "thread-1", runId: "run-1" });
    expect(result.status.state).toBe("running");
  });

  it("leaves the title to the server and reports a first run that failed", async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    await expect(
      dispatchThreadStart({
        projectId: "project-1",
        title: undefined,
        message: "start",
        worktreePath: null,
        modelSelection: selection,
        pollMs: 0,
        call: async (name, args) => {
          calls.push({ name, args });
          if (name === "thread_create") return { threadId: "thread-1", runId: null };
          return { state: "failed", lastError: "provider exited", latestRun: null };
        },
      }),
    ).rejects.toThrow("provider exited");
    expect(calls[0]?.args).toEqual({
      projectId: "project-1",
      text: "start",
      modelSelection: selection,
    });
  });
});

describe("resolveThreadCliModelSelection", () => {
  it("inherits the project default and overrides its thinking level", async () => {
    const selection = await resolveThreadCliModelSelection({
      cacheDir: makeCache(),
      project: {
        id: "project-1",
        title: "Project",
        workspaceRoot: "/tmp/project",
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("phi"),
          model: "exowatt/fable",
          options: [{ id: "thinkingLevel", value: "medium" }],
        },
      },
      thinkingLevel: "high",
    });

    expect(selection).toEqual({
      instanceId: "phi",
      model: "exowatt/fable",
      options: [{ id: "thinkingLevel", value: "high" }],
    });
  });

  it("requires explicit instance and model when the project has no default", async () => {
    await expect(
      resolveThreadCliModelSelection({
        cacheDir: makeCache(),
        project: {
          id: "project-1",
          title: "Project",
          workspaceRoot: "/tmp/project",
          defaultModelSelection: null,
        },
      }),
    ).rejects.toThrow("pass both --instance and --model");
  });

  it("rejects path-like provider instance ids before reading the cache", async () => {
    await expect(
      resolveThreadCliModelSelection({
        cacheDir: makeCache(),
        project: {
          id: "project-1",
          title: "Project",
          workspaceRoot: "/tmp/project",
          defaultModelSelection: null,
        },
        instanceId: "../../outside",
        model: "exowatt/fable",
      }),
    ).rejects.toThrow("Invalid provider instance id");
  });

  it("rejects a thinking level not advertised by the selected model", async () => {
    await expect(
      resolveThreadCliModelSelection({
        cacheDir: makeCache(),
        project: {
          id: "project-1",
          title: "Project",
          workspaceRoot: "/tmp/project",
          defaultModelSelection: null,
        },
        instanceId: "phi",
        model: "exowatt/fable",
        thinkingLevel: "xhigh",
      }),
    ).rejects.toThrow("does not support thinking level 'xhigh'");
  });
});
>>>>>>> origin/exowatt/main
