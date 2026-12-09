import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // iPhones this server pushes to straight over APNs (`ExowattPushStore`), one row per app install.
  yield* sql`
    CREATE TABLE IF NOT EXISTS exowatt_push_devices (
      device_id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      apns_token TEXT NOT NULL,
      bundle_id TEXT NOT NULL,
      apns_environment TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      registered_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  // The user's level overrides: `scope` is type, project or thread; `delta` moves the level.
  yield* sql`
    CREATE TABLE IF NOT EXISTS exowatt_push_overrides (
      scope TEXT NOT NULL,
      key TEXT NOT NULL,
      delta INTEGER NOT NULL,
      muted INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (scope, key)
    ) WITHOUT ROWID
  `;
  // Every push decision (send, hold or suppress, with its reason), kept about 30 days.
  yield* sql`
    CREATE TABLE IF NOT EXISTS exowatt_push_log (
      entry_id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      type TEXT NOT NULL,
      thread_id TEXT,
      project_id TEXT,
      level INTEGER NOT NULL,
      action TEXT NOT NULL,
      reason TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      dedupe_key TEXT,
      delivery TEXT
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_exowatt_push_log_created
    ON exowatt_push_log (created_at)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_exowatt_push_log_thread
    ON exowatt_push_log (thread_id, created_at)
  `;
});
