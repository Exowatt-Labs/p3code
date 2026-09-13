import { MessageId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { ProjectionProjectRepositoryLive } from "../../persistence/Layers/ProjectionProjects.ts";
import { ProjectionThreadMessageRepositoryLive } from "../../persistence/Layers/ProjectionThreadMessages.ts";
import { ProjectionThreadRepositoryLive } from "../../persistence/Layers/ProjectionThreads.ts";
import { ProjectionProjectRepository } from "../../persistence/Services/ProjectionProjects.ts";
import { ProjectionThreadMessageRepository } from "../../persistence/Services/ProjectionThreadMessages.ts";
import {
  ProjectionThreadRepository,
  type ProjectionThread,
} from "../../persistence/Services/ProjectionThreads.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import { ORCHESTRATION_PROJECTOR_NAMES } from "./ProjectionPipeline.ts";
import { OrchestrationProjectionSnapshotQueryLive } from "./ProjectionSnapshotQuery.ts";
import * as ThreadBackgroundLiveness from "../ThreadBackgroundLiveness.ts";
import * as ThreadPlanProgress from "../ThreadPlanProgress.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";

const now = "2026-09-03T00:00:00.000Z";
const projectId = ProjectId.make("project-origin");
const dispatcherId = ThreadId.make("thread-command-center");
const dispatchedId = ThreadId.make("thread-dispatched");
const origin = { threadId: dispatcherId, agentId: "luna-1", dispatchId: "dispatch-7" };

const layer = it.layer(
  Layer.mergeAll(
    OrchestrationProjectionSnapshotQueryLive.pipe(
      Layer.provide(ThreadBackgroundLiveness.layer),
      Layer.provide(ThreadPlanProgress.layer),
      Layer.provideMerge(RepositoryIdentityResolver.layer),
    ),
    ProjectionProjectRepositoryLive,
    ProjectionThreadRepositoryLive,
    ProjectionThreadMessageRepositoryLive,
  ).pipe(Layer.provideMerge(SqlitePersistenceMemory), Layer.provideMerge(NodeServices.layer)),
);

const resetTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM projection_state`;
  yield* sql`DELETE FROM projection_thread_messages`;
  yield* sql`DELETE FROM projection_threads`;
  yield* sql`DELETE FROM projection_projects`;
});

function threadRow(
  threadId: ThreadId,
  overrides: Partial<ProjectionThread> = {},
): ProjectionThread {
  return {
    threadId,
    projectId,
    title: threadId,
    modelSelection: { instanceId: ProviderInstanceId.make("phi"), model: "luna" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    latestTurnId: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    latestUserMessageAt: null,
    pendingApprovalCount: 0,
    pendingUserInputCount: 0,
    hasActionableProposedPlan: 0,
    deletedAt: null,
    ...overrides,
  };
}

layer("ProjectionSnapshotQuery: Exowatt thread origin", (it) => {
  it.effect("projects a persisted origin onto the thread, shell and detail reads", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const projects = yield* ProjectionProjectRepository;
      const threads = yield* ProjectionThreadRepository;
      const snapshotQuery = yield* ProjectionSnapshotQuery;

      yield* resetTables;
      yield* projects.upsert({
        projectId,
        title: "Origin project",
        workspaceRoot: "/tmp/project-origin",
        defaultModelSelection: null,
        defaultThreadEnvMode: null,
        autoPull: false,
        scripts: [],
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      });
      yield* threads.upsert(threadRow(dispatcherId));
      yield* threads.upsert(threadRow(dispatchedId, { origin }));
      for (const projector of Object.values(ORCHESTRATION_PROJECTOR_NAMES)) {
        yield* sql`
          INSERT INTO projection_state (projector, last_applied_sequence, updated_at)
          VALUES (${projector}, 2, ${now})
        `;
      }

      const snapshot = yield* snapshotQuery.getSnapshot();
      const byId = new Map(snapshot.threads.map((thread) => [thread.id, thread]));
      assert.deepStrictEqual(byId.get(dispatchedId)?.origin, origin);
      assert.ok(!("origin" in (byId.get(dispatcherId) ?? {})), "hand-made thread omits origin");

      const shell = yield* snapshotQuery.getShellSnapshot();
      const shellById = new Map(shell.threads.map((thread) => [thread.id, thread]));
      assert.deepStrictEqual(shellById.get(dispatchedId)?.origin, origin);
      assert.ok(!("origin" in (shellById.get(dispatcherId) ?? {})));

      const threadShell = yield* snapshotQuery.getThreadShellById(dispatchedId);
      assert.deepStrictEqual(Option.getOrNull(threadShell)?.origin, origin);
    }),
  );

  it.effect("projects a forwarded message's origin and keeps it across later upserts", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const projects = yield* ProjectionProjectRepository;
      const threads = yield* ProjectionThreadRepository;
      const messages = yield* ProjectionThreadMessageRepository;
      const snapshotQuery = yield* ProjectionSnapshotQuery;

      yield* resetTables;
      yield* projects.upsert({
        projectId,
        title: "Origin project",
        workspaceRoot: "/tmp/project-origin",
        defaultModelSelection: null,
        defaultThreadEnvMode: null,
        autoPull: false,
        scripts: [],
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      });
      yield* threads.upsert(threadRow(dispatcherId));
      yield* threads.upsert(threadRow(dispatchedId, { origin }));
      const forwardedId = MessageId.make("message-forwarded");
      const typedId = MessageId.make("message-typed");
      yield* messages.upsert({
        messageId: forwardedId,
        threadId: dispatchedId,
        turnId: null,
        role: "user",
        text: "Ship the release notes too.",
        isStreaming: false,
        origin,
        createdAt: now,
        updatedAt: now,
      });
      yield* messages.upsert({
        messageId: typedId,
        threadId: dispatchedId,
        turnId: null,
        role: "user",
        text: "Typed here.",
        isStreaming: false,
        createdAt: "2026-09-03T00:00:01.000Z",
        updatedAt: "2026-09-03T00:00:01.000Z",
      });
      // A later re-upsert without origin (e.g. turn binding) must not erase it.
      yield* messages.upsert({
        messageId: forwardedId,
        threadId: dispatchedId,
        turnId: null,
        role: "user",
        text: "Ship the release notes too.",
        isStreaming: false,
        createdAt: now,
        updatedAt: "2026-09-03T00:00:02.000Z",
      });
      for (const projector of Object.values(ORCHESTRATION_PROJECTOR_NAMES)) {
        yield* sql`
          INSERT INTO projection_state (projector, last_applied_sequence, updated_at)
          VALUES (${projector}, 4, ${now})
        `;
      }

      const stored = yield* messages.listByThreadId({ threadId: dispatchedId });
      assert.deepStrictEqual(
        stored.map((message) => [message.messageId, message.origin]),
        [
          [forwardedId, origin],
          [typedId, undefined],
        ],
      );

      const snapshot = yield* snapshotQuery.getSnapshot();
      const thread = snapshot.threads.find((entry) => entry.id === dispatchedId);
      assert.deepStrictEqual(
        thread?.messages.map((message) => [message.id, message.origin]),
        [
          [forwardedId, origin],
          [typedId, undefined],
        ],
      );
      assert.ok(thread?.messages[1] !== undefined && !("origin" in thread.messages[1]));

      const detail = yield* snapshotQuery.getThreadDetailById(dispatchedId);
      assert.deepStrictEqual(
        Option.getOrNull(detail)?.messages.map((message) => message.origin),
        [origin, undefined],
      );
    }),
  );

  it.effect("projects a persisted supervision record onto thread, shell and detail reads", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const projects = yield* ProjectionProjectRepository;
      const threads = yield* ProjectionThreadRepository;
      const snapshotQuery = yield* ProjectionSnapshotQuery;
      const supervision = {
        supervisorThreadId: dispatcherId,
        policy: { idleThresholdMs: 600_000, maxSessionRestarts: 1, maxFailuresPerStep: 3 },
        step: "2/5 Wire the API",
        failureCount: 1,
        restartCount: 0,
        hold: null,
        lastActionAt: now,
        updatedAt: now,
      };

      yield* resetTables;
      yield* projects.upsert({
        projectId,
        title: "Origin project",
        workspaceRoot: "/tmp/project-origin",
        defaultModelSelection: null,
        defaultThreadEnvMode: null,
        autoPull: false,
        scripts: [],
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      });
      yield* threads.upsert(threadRow(dispatcherId));
      yield* threads.upsert(threadRow(dispatchedId, { origin, supervision }));
      for (const projector of Object.values(ORCHESTRATION_PROJECTOR_NAMES)) {
        yield* sql`
          INSERT INTO projection_state (projector, last_applied_sequence, updated_at)
          VALUES (${projector}, 2, ${now})
        `;
      }

      const snapshot = yield* snapshotQuery.getSnapshot();
      const byId = new Map(snapshot.threads.map((thread) => [thread.id, thread]));
      assert.deepStrictEqual(byId.get(dispatchedId)?.supervision, supervision);
      assert.ok(
        !("supervision" in (byId.get(dispatcherId) ?? {})),
        "unsupervised thread omits supervision",
      );

      const shell = yield* snapshotQuery.getShellSnapshot();
      const shellById = new Map(shell.threads.map((thread) => [thread.id, thread]));
      assert.deepStrictEqual(shellById.get(dispatchedId)?.supervision, supervision);
      assert.ok(!("supervision" in (shellById.get(dispatcherId) ?? {})));

      const threadShell = yield* snapshotQuery.getThreadShellById(dispatchedId);
      assert.deepStrictEqual(Option.getOrNull(threadShell)?.supervision, supervision);
      const detail = yield* snapshotQuery.getThreadDetailById(dispatchedId);
      assert.deepStrictEqual(Option.getOrNull(detail)?.supervision, supervision);
    }),
  );
});
