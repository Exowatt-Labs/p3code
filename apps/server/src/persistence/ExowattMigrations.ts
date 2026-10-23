/**
 * P3's own numbered migrations, recorded in their own ledger table.
 *
 * Upstream's migrator runs only ids above the highest one recorded in
 * `effect_sql_migrations`, so a P3 migration in that chain either takes the
 * number upstream ships next (P3's old 53 did exactly that, see
 * `ExowattSchemaPatches.ts`) or, numbered high, silently suppresses every
 * later upstream migration. P3 tables therefore migrate through a second
 * Migrator over `exowatt_sql_migrations`: its ids are P3's alone, it runs after
 * the upstream chain, and a rebase never has to renumber anything.
 *
 * Add a migration as `ExowattMigrations/NNN_Name.ts` and an entry below. Never
 * edit a released one.
 */
import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";

import Exowatt001 from "./ExowattMigrations/001_ThreadHubEntries.ts";
import Exowatt002 from "./ExowattMigrations/002_ThreadIcons.ts";
import Exowatt003 from "./ExowattMigrations/003_ThreadSignals.ts";

export const EXOWATT_MIGRATIONS_TABLE = "exowatt_sql_migrations";

const exowattMigrationEntries = [
  [1, "ThreadHubEntries", Exowatt001],
  [2, "ThreadIcons", Exowatt002],
  [3, "ThreadSignals", Exowatt003],
] as const;

const run = Migrator.make({});

export const runExowattMigrations = Effect.fn("runExowattMigrations")(function* () {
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
