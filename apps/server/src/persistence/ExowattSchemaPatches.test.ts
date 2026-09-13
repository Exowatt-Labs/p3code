import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { applyExowattSchemaPatches } from "./ExowattSchemaPatches.ts";
import { runMigrations } from "./Migrations.ts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

const layer = it.layer(Layer.mergeAll(NodeSqliteClient.layerMemory()));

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
