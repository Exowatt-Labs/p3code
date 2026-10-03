import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { applyExowattSchemaPatches } from "./ExowattSchemaPatches.ts";
import { runMigrations } from "./Migrations.ts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

layer("ExowattSchemaPatches", (it) => {
  it.effect("adds the Exowatt thread/message columns after upstream migrations, idempotently", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      yield* runMigrations();

      const columns = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(projection_threads)
      `;
      assert.ok(columns.some((column) => column.name === "message_queue_json"));
      assert.ok(columns.some((column) => column.name === "exowatt_icon"));
      assert.ok(columns.some((column) => column.name === "exowatt_origin_json"));
      assert.ok(columns.some((column) => column.name === "exowatt_supervision_json"));
      const messageColumns = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(projection_thread_messages)
      `;
      assert.ok(messageColumns.some((column) => column.name === "exowatt_origin_json"));

      const secondRun = yield* applyExowattSchemaPatches();
      assert.deepStrictEqual(secondRun, []);
    }),
  );

  it.effect("does nothing before the projection tables exist", () =>
    Effect.gen(function* () {
      yield* runMigrations({ toMigrationInclusive: 4 });
      const added = yield* applyExowattSchemaPatches();
      assert.deepStrictEqual(added, []);
    }),
  );
});

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))(
  "ExowattSchemaPatches on a P3-numbered database",
  (it) => {
    it.effect(
      "applies upstream PullRequestFilesViewed when id 53 was recorded for P3's ProjectionThreadArtifacts",
      () =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;

          // A database written by an older P3 build: upstream chain through 52, then
          // P3's own migration 53 recorded under its name.
          yield* runMigrations({ toMigrationInclusive: 52 });
          yield* sql`DROP TABLE IF EXISTS projection_thread_artifacts`;
          yield* sql`
          INSERT INTO effect_sql_migrations (migration_id, name)
          VALUES (53, 'ProjectionThreadArtifacts')
        `;

          const executed = yield* runMigrations();
          assert.deepStrictEqual(
            executed.map(([id]) => id),
            [54],
          );

          const tables = yield* sql<{ readonly name: string }>`
          SELECT name FROM sqlite_master
          WHERE type = 'table'
            AND name IN ('pull_request_files_viewed', 'projection_thread_artifacts')
          ORDER BY name
        `;
          assert.deepStrictEqual(
            tables.map((table) => table.name),
            ["projection_thread_artifacts", "pull_request_files_viewed"],
          );
          const threadColumns = yield* sql<{ readonly name: string }>`
          PRAGMA table_info(projection_threads)
        `;
          assert.ok(threadColumns.some((column) => column.name === "auto_settle_disabled_at"));

          assert.deepStrictEqual(yield* applyExowattSchemaPatches(), []);
        }),
    );
  },
);
