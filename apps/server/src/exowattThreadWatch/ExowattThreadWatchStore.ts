// exowatt: durable thread watches (`thread_watch`), one row per watcher and watched thread, so a
// coordinator keeps its wake-ups across a server restart. Kept out of the v2 event log: P3-only
// coordination state that no client renders.
import { ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

export const ThreadWatchRow = Schema.Struct({
  watcherThreadId: ThreadId,
  watchedThreadId: ThreadId,
  stallMinutes: Schema.Number,
  watchedAt: Schema.String,
});
export type ThreadWatchRow = typeof ThreadWatchRow.Type;

export class ExowattThreadWatchStoreError extends Schema.TaggedError<ExowattThreadWatchStoreError>()(
  "ExowattThreadWatchStoreError",
  { operation: Schema.String },
) {
  override get message(): string {
    return `the thread watch store could not ${this.operation}`;
  }
}

const storeError = (operation: string) => (cause: unknown) =>
  Effect.logWarning("Thread watch store query failed", { operation, cause }).pipe(
    Effect.andThen(Effect.fail(new ExowattThreadWatchStoreError({ operation }))),
  );

export class ExowattThreadWatchStore extends Context.Service<
  ExowattThreadWatchStore,
  {
    readonly list: () => Effect.Effect<ReadonlyArray<ThreadWatchRow>, ExowattThreadWatchStoreError>;
    readonly upsert: (row: ThreadWatchRow) => Effect.Effect<void, ExowattThreadWatchStoreError>;
    readonly remove: (
      watcherThreadId: ThreadId,
      watchedThreadIds: ReadonlyArray<ThreadId>,
    ) => Effect.Effect<void, ExowattThreadWatchStoreError>;
    /** Every watch the thread is on either side of. */
    readonly removeThread: (
      threadId: ThreadId,
    ) => Effect.Effect<void, ExowattThreadWatchStoreError>;
  }
>()("t3/exowattThreadWatch/ExowattThreadWatchStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const listRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ThreadWatchRow,
    execute: () => sql`
      SELECT
        watcher_thread_id AS "watcherThreadId",
        watched_thread_id AS "watchedThreadId",
        stall_minutes AS "stallMinutes",
        watched_at AS "watchedAt"
      FROM exowatt_thread_watches
      ORDER BY watched_at
    `,
  });

  const list: ExowattThreadWatchStore["Service"]["list"] = () =>
    listRows(undefined).pipe(Effect.catch(storeError("list watches")));

  const upsert: ExowattThreadWatchStore["Service"]["upsert"] = (row) =>
    sql`
      INSERT INTO exowatt_thread_watches
        (watcher_thread_id, watched_thread_id, stall_minutes, watched_at)
      VALUES (${row.watcherThreadId}, ${row.watchedThreadId}, ${row.stallMinutes}, ${row.watchedAt})
      ON CONFLICT (watcher_thread_id, watched_thread_id) DO UPDATE SET
        stall_minutes = excluded.stall_minutes
    `.pipe(Effect.asVoid, Effect.catch(storeError("save a watch")));

  const remove: ExowattThreadWatchStore["Service"]["remove"] = (
    watcherThreadId,
    watchedThreadIds,
  ) =>
    watchedThreadIds.length === 0
      ? Effect.void
      : sql`
          DELETE FROM exowatt_thread_watches
          WHERE watcher_thread_id = ${watcherThreadId}
            AND ${sql.in("watched_thread_id", watchedThreadIds)}
        `.pipe(Effect.asVoid, Effect.catch(storeError("remove a watch")));

  const removeThread: ExowattThreadWatchStore["Service"]["removeThread"] = (threadId) =>
    sql`
      DELETE FROM exowatt_thread_watches
      WHERE watcher_thread_id = ${threadId} OR watched_thread_id = ${threadId}
    `.pipe(Effect.asVoid, Effect.catch(storeError("remove a thread's watches")));

  return ExowattThreadWatchStore.of({ list, upsert, remove, removeThread });
});

export const layer = Layer.effect(ExowattThreadWatchStore, make);
