import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

/**
 * Per-thread artifact index (outputs the thread produced, sources it
 * consulted). Rows are derived by `projection.thread-artifacts`, which
 * bootstraps from sequence 0, so no legacy backfill is needed here: the first
 * boot after this migration replays every thread's history into the table.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS projection_thread_artifacts (
      thread_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      artifact_key TEXT NOT NULL,
      label TEXT NOT NULL,
      path TEXT,
      url TEXT,
      server TEXT,
      detail TEXT,
      origin TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      count INTEGER NOT NULL DEFAULT 1,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      first_turn_id TEXT,
      first_activity_id TEXT,
      first_harness TEXT,
      last_turn_id TEXT,
      last_activity_id TEXT,
      last_harness TEXT,
      PRIMARY KEY (thread_id, kind, artifact_key)
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_projection_thread_artifacts_thread_seen
    ON projection_thread_artifacts(thread_id, pinned DESC, last_seen_at DESC)
  `;
});
