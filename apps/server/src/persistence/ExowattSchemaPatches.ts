import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { runExowattMigrations } from "./ExowattMigrations.ts";
import MigrationPullRequestFilesViewed from "./Migrations/053_PullRequestFilesViewed.ts";

/**
 * Exowatt-only schema repairs, applied idempotently after the upstream
 * migration chain instead of as numbered migrations.
 *
 * The Migrator skips every migration whose id is <= the highest applied id, so
 * a fork-numbered migration would either collide with upstream's next number
 * (same id, different schema) or, if numbered high, silently suppress every
 * future upstream migration. Presence checks sidestep both hazards and rebase
 * cleanly because no upstream file gains a new entry.
 *
 * History: P3 once shipped `projection_thread_artifacts` as numbered migration
 * 53, and upstream later took 53 for `PullRequestFilesViewed`. Databases that
 * recorded P3's 53 skip upstream's, so `ensurePullRequestFilesViewed` creates
 * upstream's table when it is missing. The P3 v1 columns (thread icon, origin,
 * supervision, message queue) and the artifacts table are no longer created:
 * orchestration v2 reads none of them, and they survive untouched in databases
 * that already have them.
 *
 * New P3 tables are numbered migrations in P3's own ledger
 * (`ExowattMigrations.ts`), run here after the repairs.
 */
const tableExists = (table: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${table}
    `;
    return rows.length > 0;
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
  const added: Array<string> = [];
  if (yield* ensurePullRequestFilesViewed) {
    added.push("pull_request_files_viewed");
  }
  if (added.length > 0) {
    yield* Effect.log("Exowatt schema patches applied").pipe(
      Effect.annotateLogs({ patches: added }),
    );
  }
  yield* runExowattMigrations();
  return added as ReadonlyArray<string>;
});
