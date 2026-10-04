import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // The thread Hub's overlay (`ExowattThreadHubStore`): one row per item the
  // user pinned, hid or added by hand. `kind` and `item_key` are the client's
  // item identity. A row with no manual columns and neither flag set is
  // deleted rather than kept, so the table only holds what the user did.
  // The manual columns are set together: `manual_title` present means the row
  // is a hand-added entry.
  yield* sql`
    CREATE TABLE IF NOT EXISTS exowatt_thread_hub_entries (
      thread_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      item_key TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      hidden INTEGER NOT NULL DEFAULT 0,
      manual_title TEXT,
      manual_url TEXT,
      manual_path TEXT,
      manual_note TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (thread_id, kind, item_key)
    ) WITHOUT ROWID
  `;
});
