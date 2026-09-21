import {
  OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationReadModel,
  type ThreadArtifactAddedPayload,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { decideOrchestrationCommand } from "./decider.ts";

const decodeCommand = Schema.decodeUnknownEffect(OrchestrationCommand);

type PlannedEvent = Omit<OrchestrationEvent, "sequence">;

function single(decided: PlannedEvent | ReadonlyArray<PlannedEvent>): PlannedEvent {
  const event = Array.isArray(decided) ? decided[0] : (decided as PlannedEvent);
  if (event === undefined) throw new Error("expected one event");
  return event;
}

const NOW = "2026-01-01T00:00:00.000Z";
const THREAD_ID = ThreadId.make("thread-1");

const readModel: OrchestrationReadModel = {
  snapshotSequence: 0,
  projects: [
    {
      id: ProjectId.make("project-1"),
      title: "Project",
      workspaceRoot: "/repo",
      defaultModelSelection: null,
      scripts: [],
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
    },
  ],
  threads: [
    {
      id: THREAD_ID,
      projectId: ProjectId.make("project-1"),
      title: "Thread",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      latestTurn: null,
      createdAt: NOW,
      updatedAt: NOW,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      pullRequests: [],
      artifacts: [],
      deletedAt: null,
      messages: [],
      proposedPlans: [],
      activities: [],
      checkpoints: [],
      session: null,
    },
  ],
  updatedAt: NOW,
};

it.layer(NodeServices.layer)("thread artifact decider", (it) => {
  it.effect("pin, unpin and remove translate to their events with the artifact key", () =>
    Effect.gen(function* () {
      for (const [type, expected] of [
        ["thread.artifact.pin", "thread.artifact-pinned"],
        ["thread.artifact.unpin", "thread.artifact-unpinned"],
        ["thread.artifact.remove", "thread.artifact-removed"],
      ] as const) {
        const command = yield* decodeCommand({
          type,
          commandId: `cmd-${type}`,
          threadId: THREAD_ID,
          kind: "file-output",
          key: "src/a.ts",
        });
        const event = single(yield* decideOrchestrationCommand({ readModel, command }));
        expect(event.type).toBe(expected);
        expect(event.payload).toMatchObject({
          threadId: THREAD_ID,
          kind: "file-output",
          key: "src/a.ts",
        });
      }
    }),
  );

  it.effect("add produces a pinned, user-origin artifact row", () =>
    Effect.gen(function* () {
      const command = yield* decodeCommand({
        type: "thread.artifact.add",
        commandId: "cmd-add",
        threadId: THREAD_ID,
        artifact: {
          kind: "url-fetch",
          key: "https://example.com/spec",
          label: "example.com/spec",
          url: "https://example.com/spec",
        },
      });
      const event = single(yield* decideOrchestrationCommand({ readModel, command }));
      expect(event.type).toBe("thread.artifact-added");
      const payload = event.payload as ThreadArtifactAddedPayload;
      expect(payload.artifact).toMatchObject({
        kind: "url-fetch",
        key: "https://example.com/spec",
        threadId: THREAD_ID,
        origin: "user",
        pinned: true,
        count: 1,
      });
      expect(payload.artifact.firstSeenAt).toBe(payload.artifact.lastSeenAt);
    }),
  );

  it.effect("rejects artifact commands for unknown threads", () =>
    Effect.gen(function* () {
      const command = yield* decodeCommand({
        type: "thread.artifact.pin",
        commandId: "cmd-missing",
        threadId: ThreadId.make("thread-missing"),
        kind: "file-output",
        key: "src/a.ts",
      });
      const result = yield* Effect.result(decideOrchestrationCommand({ readModel, command }));
      expect(result._tag).toBe("Failure");
    }),
  );
});
