import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // A thread watching another for milestones (`ExowattThreadWatchStore`): the
  // watcher is woken with a coalesced report. `stall_minutes` 0 is no stall report.
  yield* sql`
    CREATE TABLE IF NOT EXISTS exowatt_thread_watches (
      watcher_thread_id TEXT NOT NULL,
      watched_thread_id TEXT NOT NULL,
      stall_minutes INTEGER NOT NULL,
      watched_at TEXT NOT NULL,
      PRIMARY KEY (watcher_thread_id, watched_thread_id)
    ) WITHOUT ROWID
  `;
});
