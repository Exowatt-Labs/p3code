/**
 * exowatt: getSubagentHistory pages one agent's activity trail out of the
 * append-only event log, since the projection only keeps the latest
 * task.progress row per task.
 */
import { ThreadId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import { OrchestrationProjectionSnapshotQueryLive } from "./ProjectionSnapshotQuery.ts";
import * as ThreadBackgroundLiveness from "../ThreadBackgroundLiveness.ts";
import * as ThreadPlanProgress from "../ThreadPlanProgress.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";

const layer = it.layer(
  OrchestrationProjectionSnapshotQueryLive.pipe(
    Layer.provide(ThreadBackgroundLiveness.layer),
    Layer.provide(ThreadPlanProgress.layer),
    Layer.provideMerge(RepositoryIdentityResolver.layer),
    Layer.provideMerge(SqlitePersistenceMemory),
    Layer.provideMerge(NodeServices.layer),
  ),
);

const threadId = ThreadId.make("thread-history");

function activityEvent(
  index: number,
  kind: string,
  payload: Record<string, unknown>,
  stream = threadId,
) {
  const at = `2026-09-01T10:00:${String(index).padStart(2, "0")}.000Z`;
  return {
    eventId: `evt-${stream}-${index}`,
    streamId: stream,
    at,
    payloadJson: JSON.stringify({
      threadId: stream,
      activity: {
        // Same stable id every tick: the projection replaces, the log keeps all.
        id: kind === "task.progress" ? `task-progress:${stream}:${payload.taskId}` : `a-${index}`,
        tone: "info",
        kind,
        summary: kind,
        payload,
        turnId: null,
        createdAt: at,
      },
    }),
  };
}

layer("ProjectionSnapshotQuery.getSubagentHistory", (it) => {
  it.effect("returns one agent's rows chronologically and pages older by sequence", () =>
    Effect.gen(function* () {
      const query = yield* ProjectionSnapshotQuery;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DELETE FROM orchestration_events`;

      const rows = [
        activityEvent(0, "task.started", { taskId: "agent-a", title: "A" }),
        activityEvent(1, "task.progress", { taskId: "agent-a", summary: "step 1" }),
        activityEvent(2, "task.progress", { taskId: "agent-b", summary: "other agent" }),
        activityEvent(3, "task.progress", { taskId: "agent-a", summary: "step 2" }),
        // Attributed tool row: matched via agentId, not taskId.
        activityEvent(4, "tool.completed", { agentId: "agent-a", itemType: "command_execution" }),
        activityEvent(
          5,
          "task.progress",
          { taskId: "agent-a", summary: "in another thread" },
          ThreadId.make("thread-other"),
        ),
        activityEvent(6, "task.completed", { taskId: "agent-a", summary: "done" }),
      ];
      for (const [version, row] of rows.entries()) {
        yield* sql`
          INSERT INTO orchestration_events (
            event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
            command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json
          ) VALUES (
            ${row.eventId}, 'thread', ${row.streamId}, ${version}, 'thread.activity-appended', ${row.at},
            NULL, NULL, NULL, 'system', ${row.payloadJson}, '{}'
          )
        `;
      }

      const all = yield* query.getSubagentHistory({ threadId, taskId: "agent-a" });
      assert.deepStrictEqual(
        all.entries.map((entry) => entry.activity.kind),
        ["task.started", "task.progress", "task.progress", "tool.completed", "task.completed"],
      );
      assert.deepStrictEqual(
        all.entries.map((entry) => (entry.activity.payload as { summary?: string }).summary),
        [undefined, "step 1", "step 2", undefined, "done"],
      );
      assert.strictEqual(all.nextBefore, null);
      for (let index = 1; index < all.entries.length; index += 1) {
        assert.isAbove(all.entries[index]!.sequence, all.entries[index - 1]!.sequence);
      }

      // Newest page first, then follow the cursor back to the start.
      const page1 = yield* query.getSubagentHistory({ threadId, taskId: "agent-a", limit: 2 });
      assert.deepStrictEqual(
        page1.entries.map((entry) => entry.activity.kind),
        ["tool.completed", "task.completed"],
      );
      assert.strictEqual(page1.nextBefore, page1.entries[0]!.sequence);
      const page2 = yield* query.getSubagentHistory({
        threadId,
        taskId: "agent-a",
        limit: 2,
        before: page1.nextBefore!,
      });
      assert.deepStrictEqual(
        page2.entries.map((entry) => entry.activity.kind),
        ["task.progress", "task.progress"],
      );
      const page3 = yield* query.getSubagentHistory({
        threadId,
        taskId: "agent-a",
        limit: 2,
        before: page2.nextBefore!,
      });
      assert.deepStrictEqual(
        page3.entries.map((entry) => entry.activity.kind),
        ["task.started"],
      );
      assert.strictEqual(page3.nextBefore, null);

      const none = yield* query.getSubagentHistory({ threadId, taskId: "nobody" });
      assert.deepStrictEqual(none, { entries: [], nextBefore: null });
    }),
  );
});
