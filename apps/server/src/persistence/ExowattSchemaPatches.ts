import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import MigrationPullRequestFilesViewed from "./Migrations/053_PullRequestFilesViewed.ts";

/**
 * Exowatt-only schema additions, applied idempotently after the upstream
 * migration chain instead of as numbered migrations.
 *
 * The Migrator skips every migration whose id is <= the highest applied id, so
 * a fork-numbered migration would either collide with upstream's next number
 * (same id, different schema) or, if numbered high, silently suppress every
 * future upstream migration. Column presence checks sidestep both hazards and
 * rebase cleanly because no upstream file gains a new entry.
 *
 * History: P3 once shipped `projection_thread_artifacts` as numbered migration
 * 53, and upstream later took 53 for `PullRequestFilesViewed`. Databases that
 * recorded P3's 53 skip upstream's, so these patches create both tables when
 * they are missing (see `ensurePullRequestFilesViewed`).
 */
export const EXOWATT_PROJECTION_THREAD_ICON_COLUMN = "exowatt_icon";
/** JSON `ThreadOrigin` — which thread/agent dispatched this thread. NULL = created by hand. */
export const EXOWATT_PROJECTION_THREAD_ORIGIN_COLUMN = "exowatt_origin_json";
/** JSON `ThreadOrigin` on a user message — which thread/agent forwarded it. NULL = typed here. */
export const EXOWATT_PROJECTION_MESSAGE_ORIGIN_COLUMN = "exowatt_origin_json";
/** JSON `ThreadSupervision` — keep-alive policy + supervisor bookkeeping. NULL = not supervised. */
export const EXOWATT_PROJECTION_THREAD_SUPERVISION_COLUMN = "exowatt_supervision_json";

const tableExists = (table: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${table}
    `;
    return rows.length > 0;
  });

const ensureColumn = (table: string, column: string, definition: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(${sql(table)})`;
    if (columns.some((entry) => entry.name === column)) {
      return false;
    }
    yield* sql.unsafe(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    return true;
  });

/**
 * Per-thread artifact index (outputs the thread produced, sources it
 * consulted). Rows are derived by `projection.thread-artifacts`, which
 * bootstraps from sequence 0, so no backfill is needed: the first boot after
 * the table appears replays every thread's history into it.
 */
const ensureProjectionThreadArtifacts = Effect.gen(function* () {
  if (yield* tableExists("projection_thread_artifacts")) {
    return false;
  }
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
  return true;
});

/**
 * Upstream migration 53 (`PullRequestFilesViewed`) never runs on databases
 * that recorded id 53 for P3's former `ProjectionThreadArtifacts` migration,
 * because the migrator only runs ids above the highest recorded one. Once id 53
 * is recorded, apply upstream's DDL (itself `IF NOT EXISTS`) when its table is
 * missing. Before that, leave it to the migrator.
 */
const ensurePullRequestFilesViewed = Effect.gen(function* () {
  if (yield* tableExists("pull_request_files_viewed")) {
    return false;
  }
  if (!(yield* tableExists("effect_sql_migrations"))) {
    return false;
  }
  const sql = yield* SqlClient.SqlClient;
  const recorded = yield* sql<{ readonly migrationId: number }>`
    SELECT migration_id AS "migrationId" FROM effect_sql_migrations WHERE migration_id = 53
  `;
  if (recorded.length === 0) {
    return false;
  }
  yield* MigrationPullRequestFilesViewed;
  return true;
});

export const applyExowattSchemaPatches = Effect.fn("applyExowattSchemaPatches")(function* () {
  if (!(yield* tableExists("projection_threads"))) {
    return [] as ReadonlyArray<string>;
  }
  const added: Array<string> = [];
  if (yield* ensureColumn("projection_threads", EXOWATT_PROJECTION_THREAD_ICON_COLUMN, "TEXT")) {
    added.push(`projection_threads.${EXOWATT_PROJECTION_THREAD_ICON_COLUMN}`);
  }
  if (yield* ensureColumn("projection_threads", EXOWATT_PROJECTION_THREAD_ORIGIN_COLUMN, "TEXT")) {
    added.push(`projection_threads.${EXOWATT_PROJECTION_THREAD_ORIGIN_COLUMN}`);
  }
  if (
    yield* ensureColumn("projection_threads", EXOWATT_PROJECTION_THREAD_SUPERVISION_COLUMN, "TEXT")
  ) {
    added.push(`projection_threads.${EXOWATT_PROJECTION_THREAD_SUPERVISION_COLUMN}`);
  }
  if (
    (yield* tableExists("projection_thread_messages")) &&
    (yield* ensureColumn(
      "projection_thread_messages",
      EXOWATT_PROJECTION_MESSAGE_ORIGIN_COLUMN,
      "TEXT",
    ))
  ) {
    added.push(`projection_thread_messages.${EXOWATT_PROJECTION_MESSAGE_ORIGIN_COLUMN}`);
  }
  if (yield* ensureColumn("projection_threads", "message_queue_json", "TEXT")) {
    added.push("projection_threads.message_queue_json");
  }
  if (yield* ensureProjectionThreadArtifacts) {
    added.push("projection_thread_artifacts");
  }
  if (yield* ensurePullRequestFilesViewed) {
    added.push("pull_request_files_viewed");
  }
  if (added.length > 0) {
    yield* Effect.log("Exowatt schema patches applied").pipe(
      Effect.annotateLogs({ patches: added }),
    );
  }
  return added;
});
