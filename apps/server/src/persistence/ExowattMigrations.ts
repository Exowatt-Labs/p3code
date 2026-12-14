// P3's numbered migrations, in their own `exowatt_sql_migrations` ledger after upstream's chain:
// a P3 id in `effect_sql_migrations` would take upstream's next number or, numbered high,
// suppress every later upstream migration (the migrator skips ids <= the highest recorded).
// Add `ExowattMigrations/NNN_Name.ts` plus an entry below; never edit a released one.
import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import Exowatt001 from "./ExowattMigrations/001_ThreadHubEntries.ts";
import Exowatt002 from "./ExowattMigrations/002_ThreadIcons.ts";
import Exowatt003 from "./ExowattMigrations/003_ThreadSignals.ts";
import Exowatt004 from "./ExowattMigrations/004_ThreadWatches.ts";
import Exowatt005 from "./ExowattMigrations/005_PushNotifications.ts";

export const EXOWATT_MIGRATIONS_TABLE = "exowatt_sql_migrations";

const exowattMigrationEntries = [
  [1, "ThreadHubEntries", Exowatt001],
  [2, "ThreadIcons", Exowatt002],
  [3, "ThreadSignals", Exowatt003],
  [4, "ThreadWatches", Exowatt004],
  [5, "PushNotifications", Exowatt005],
] as const;

const run = Migrator.make({});

export const runExowattMigrations = Effect.fn("runExowattMigrations")(function* () {
  // Like upstream's chain, a current ledger takes no write lock, so a read-only recheck passes.
  const sql = yield* SqlClient.SqlClient;
  const ledger = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${EXOWATT_MIGRATIONS_TABLE}
  `;
  if (ledger.length > 0) {
    const [latest] = yield* sql<{ readonly id: number | null }>`
      SELECT MAX(migration_id) AS id FROM ${sql(EXOWATT_MIGRATIONS_TABLE)}
    `;
    const head = exowattMigrationEntries[exowattMigrationEntries.length - 1]![0];
    if ((latest?.id ?? 0) >= head) return [];
  }
  const executed = yield* run({
    table: EXOWATT_MIGRATIONS_TABLE,
    loader: Migrator.fromRecord(
      Object.fromEntries(
        exowattMigrationEntries.map(([id, name, migration]) => [`${id}_${name}`, migration]),
      ),
    ),
  });
  if (executed.length > 0) {
    yield* Effect.log("Exowatt migrations ran successfully").pipe(
      Effect.annotateLogs({ migrations: executed.map(([id, name]) => `${id}_${name}`) }),
    );
  }
  return executed;
});
