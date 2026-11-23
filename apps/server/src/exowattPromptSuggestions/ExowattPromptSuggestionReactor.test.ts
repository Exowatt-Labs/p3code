import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  type ModelSelection,
  type OrchestrationV2Run,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import {
  ExowattPromptSuggestionReactor,
  isSuggestionRun,
  layer as reactorLayer,
  promptSuggestionModel,
} from "./ExowattPromptSuggestionReactor.ts";

const models = (...slugs: string[]) => slugs.map((slug) => ({ slug }));

describe("promptSuggestionModel", () => {
  it("picks the newest Haiku on the session model's own Phi provider", () => {
    assert.strictEqual(
      promptSuggestionModel(
        models("exowatt/opus", "exowatt/sonnet", "exowatt/haiku", "anthropic/claude-haiku-5-5"),
        "exowatt/opus",
      ),
      "exowatt/haiku",
    );
    assert.strictEqual(
      promptSuggestionModel(
        models(
          "anthropic/claude-opus-5-5",
          "anthropic/claude-haiku-4-5-20251001",
          "anthropic/claude-haiku-5-5",
          "anthropic/claude-haiku-4-5",
        ),
        "anthropic/claude-opus-5-5",
      ),
      "anthropic/claude-haiku-5-5",
    );
  });

  it("falls back to small, then Sonnet-class models, and never to gemini by its 'mini'", () => {
    assert.strictEqual(
      promptSuggestionModel(
        models("exowatt/opus", "exowatt/luna", "exowatt/sonnet"),
        "exowatt/opus",
      ),
      "exowatt/luna",
    );
    assert.strictEqual(
      promptSuggestionModel(
        models("exowatt/gemini-4-neon", "exowatt/sonnet"),
        "exowatt/gemini-4-neon",
      ),
      "exowatt/sonnet",
    );
    assert.strictEqual(promptSuggestionModel(models("exowatt/gemini-4-neon"), "exowatt/x"), null);
  });

  it("reads unprefixed Claude and Codex models and skips models text generation cannot run", () => {
    assert.strictEqual(
      promptSuggestionModel(models("claude-opus-5-5", "claude-haiku-5-5"), "claude-opus-5-5"),
      "claude-haiku-5-5",
    );
    assert.strictEqual(
      promptSuggestionModel(models("gpt-6.1-sol", "gpt-6-luna"), "gpt-6.1-sol"),
      "gpt-6-luna",
    );
    assert.strictEqual(
      promptSuggestionModel(
        [{ slug: "acme/haiku", supportsTextGeneration: false }, { slug: "acme/sonnet" }],
        "acme/opus",
      ),
      "acme/sonnet",
    );
  });
});

const threadId = ThreadId.make("thread-suggest");
const now = DateTime.makeUnsafe("2026-11-23T00:00:00.000Z");
const phi = ProviderInstanceId.make("phi");
const run = (overrides: Partial<OrchestrationV2Run> = {}): OrchestrationV2Run => ({
  id: RunId.make("run-1"),
  threadId,
  ordinal: 1,
  providerInstanceId: phi,
  modelSelection: { instanceId: phi, model: "exowatt/opus" },
  providerThreadId: null,
  userMessageId: MessageId.make("message-1"),
  rootNodeId: null,
  activeAttemptId: null,
  status: "completed",
  requestedAt: now,
  startedAt: now,
  completedAt: now,
  checkpointId: null,
  contextHandoffId: null,
  ...overrides,
});

describe("isSuggestionRun", () => {
  it("takes completed runs a person started", () => {
    assert.isTrue(isSuggestionRun(run()));
    assert.isFalse(isSuggestionRun(run({ status: "running" })));
    assert.isFalse(isSuggestionRun(run({ status: "failed" })));
    assert.isFalse(isSuggestionRun(run({ delegatedTaskId: "node-1" as never })));
  });
});

interface Harness {
  readonly enabled?: boolean;
  readonly delegated?: boolean;
  readonly latestRunId?: RunId;
  readonly userText?: string;
}

function makeLayer(harness: Harness) {
  const calls: Array<{ model: ModelSelection; userMessage: string; assistantMessage: string }> = [];
  const offered: Array<{ runId: RunId; suggestions: ReadonlyArray<string> }> = [];
  const dependencies = Layer.mergeAll(
    Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.empty }),
    Layer.mock(ProjectionStore.ProjectionStoreV2)({
      getThread: () =>
        Effect.succeed({
          projectId: ProjectId.make("project-1"),
          worktreePath: "/repo",
          deletedAt: null,
          lineage: { relationshipToParent: harness.delegated ? "subagent" : null },
          delegatedFrom: null,
        } as never),
      getThreadRecords: (_threadId, fields, filter) =>
        Effect.succeed(
          (fields.includes("runs" as never)
            ? { runs: [{ id: harness.latestRunId ?? RunId.make("run-1") }] }
            : filter?.messageRoles?.includes("assistant")
              ? {
                  messages: [
                    { role: "assistant", text: "Looking…" },
                    { role: "assistant", text: "Done. Want a PR?" },
                    { role: "assistant", text: "  " },
                  ],
                }
              : {
                  messages: [{ role: "user", text: harness.userText ?? "Fix the sidebar" }],
                }) as never,
        ),
    }),
    Layer.mock(ProjectStore.ProjectStoreV2)({ get: () => Effect.succeedNone }),
    Layer.mock(TextGeneration.TextGeneration)({
      generatePromptSuggestions: (input) =>
        Effect.sync(() => {
          calls.push({
            model: input.modelSelection,
            userMessage: input.userMessage,
            assistantMessage: input.assistantMessage,
          });
          return { suggestions: ["Open the PR", "Run the tests"] };
        }),
    }),
    Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
      getInstance: () =>
        Effect.succeed({
          snapshot: {
            getSnapshot: Effect.succeed({ models: models("exowatt/opus", "exowatt/haiku") }),
          },
        } as never),
    }),
    Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
      offerPromptSuggestions: (input) =>
        Effect.sync(() => {
          offered.push({ runId: input.runId, suggestions: input.suggestions });
        }),
    }),
    ServerSettings.layerTest({ promptSuggestionsEnabled: harness.enabled ?? true }),
  );
  return { layer: reactorLayer.pipe(Layer.provide(dependencies)), calls, offered };
}

const considerAndDrain = (value: OrchestrationV2Run) =>
  Effect.gen(function* () {
    const reactor = yield* ExowattPromptSuggestionReactor;
    yield* reactor.consider(value);
    yield* reactor.drain;
  });

describe("ExowattPromptSuggestionReactor", () => {
  it.effect("offers suggestions from the provider's Haiku for the latest completed run", () => {
    const { layer, calls, offered } = makeLayer({});
    return Effect.gen(function* () {
      yield* considerAndDrain(run());
      // A later update of the same run never costs a second call.
      yield* considerAndDrain(run());
      assert.deepEqual(calls, [
        {
          model: { instanceId: phi, model: "exowatt/haiku" },
          userMessage: "Fix the sidebar",
          assistantMessage: "Done. Want a PR?",
        },
      ]);
      assert.deepEqual(offered, [
        { runId: RunId.make("run-1"), suggestions: ["Open the PR", "Run the tests"] },
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("stays silent when off, stale, delegated, or after a slash command", () =>
    Effect.gen(function* () {
      for (const harness of [
        { enabled: false },
        { latestRunId: RunId.make("run-2") },
        { delegated: true },
        { userText: "/compact" },
      ] satisfies Harness[]) {
        const { layer, calls, offered } = makeLayer(harness);
        yield* considerAndDrain(run()).pipe(Effect.provide(layer));
        assert.deepEqual([calls.length, offered.length], [0, 0], JSON.stringify(harness));
      }
    }),
  );
});
