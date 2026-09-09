import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

/**
 * Exowatt-only schema additions, applied idempotently after the upstream
 * migration chain instead of as numbered migrations.
 *
 * The Migrator skips every migration whose id is <= the highest applied id, so
 * a fork-numbered migration would either collide with upstream's next number
 * (same id, different schema) or, if numbered high, silently suppress every
 * future upstream migration. Column presence checks sidestep both hazards and
 * rebase cleanly because no upstream file gains a new entry.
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
  if (added.length > 0) {
    yield* Effect.log("Exowatt schema patches applied").pipe(
      Effect.annotateLogs({ columns: added }),
    );
  }
  return added;
});
