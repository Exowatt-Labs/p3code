// exowatt: durable state for direct APNs pushes: registered devices, the user's level overrides and
// the push log (every decision, ~30 days). P3-only and kept out of the v2 event log.
import type {
  ExowattPushAction,
  ExowattPushApnsEnvironment,
  ExowattPushLevel,
  ExowattPushLogEntry,
  ExowattPushOverride,
  ExowattPushOverrideScope,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const PUSH_LOG_RETENTION_DAYS = 30;

export interface PushDeviceRow {
  readonly deviceId: string;
  readonly label: string;
  readonly apnsToken: string;
  readonly bundleId: string;
  readonly apnsEnvironment: ExowattPushApnsEnvironment;
  readonly enabled: boolean;
}

export interface PushLogRow extends ExowattPushLogEntry {
  readonly dedupeKey: string | null;
}

export class ExowattPushStoreError extends Schema.TaggedError<ExowattPushStoreError>()(
  "ExowattPushStoreError",
  { operation: Schema.String },
) {
  override get message(): string {
    return `the push store could not ${this.operation}`;
  }
}

const storeError = (operation: string) => (cause: unknown) =>
  Effect.logWarning("Push store query failed", { operation, cause }).pipe(
    Effect.andThen(Effect.fail(new ExowattPushStoreError({ operation }))),
  );

type Result<A> = Effect.Effect<A, ExowattPushStoreError>;

export class ExowattPushStore extends Context.Service<
  ExowattPushStore,
  {
    readonly upsertDevice: (device: PushDeviceRow, nowIso: string) => Result<void>;
    readonly removeDevices: (deviceIds: ReadonlyArray<string>) => Result<void>;
    readonly listDevices: () => Result<ReadonlyArray<PushDeviceRow>>;
    readonly listOverrides: () => Result<ReadonlyArray<ExowattPushOverride>>;
    /** Null removes the override. */
    readonly setOverride: (
      scope: ExowattPushOverrideScope,
      key: string,
      override: { readonly delta: number; readonly muted: boolean } | null,
      nowIso: string,
    ) => Result<void>;
    /** Appends one decision and drops entries past the retention window. */
    readonly appendLog: (entry: PushLogRow) => Result<void>;
    /** Newest first. */
    readonly listLog: (query: {
      readonly threadId?: string | undefined;
      readonly sinceIso?: string | undefined;
      readonly limit: number;
    }) => Result<ReadonlyArray<PushLogRow>>;
  }
>()("t3/exowattPush/ExowattPushStore") {}

interface DeviceDbRow {
  readonly deviceId: string;
  readonly label: string;
  readonly apnsToken: string;
  readonly bundleId: string;
  readonly apnsEnvironment: string;
  readonly enabled: number;
}

interface LogDbRow {
  readonly id: string;
  readonly createdAt: string;
  readonly type: string;
  readonly threadId: string | null;
  readonly projectId: string | null;
  readonly level: number;
  readonly action: string;
  readonly reason: string;
  readonly title: string;
  readonly body: string;
  readonly dedupeKey: string | null;
  readonly delivery: string | null;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const upsertDevice: ExowattPushStore["Service"]["upsertDevice"] = (device, nowIso) =>
    sql`
      INSERT INTO exowatt_push_devices
        (device_id, label, apns_token, bundle_id, apns_environment, enabled, registered_at, updated_at)
      VALUES (${device.deviceId}, ${device.label}, ${device.apnsToken}, ${device.bundleId},
        ${device.apnsEnvironment}, ${device.enabled ? 1 : 0}, ${nowIso}, ${nowIso})
      ON CONFLICT (device_id) DO UPDATE SET
        label = excluded.label,
        apns_token = excluded.apns_token,
        bundle_id = excluded.bundle_id,
        apns_environment = excluded.apns_environment,
        enabled = excluded.enabled,
        updated_at = excluded.updated_at
    `.pipe(Effect.asVoid, Effect.catch(storeError("save a device")));

  const removeDevices: ExowattPushStore["Service"]["removeDevices"] = (deviceIds) =>
    deviceIds.length === 0
      ? Effect.void
      : sql`DELETE FROM exowatt_push_devices WHERE ${sql.in("device_id", deviceIds)}`.pipe(
          Effect.asVoid,
          Effect.catch(storeError("remove a device")),
        );

  const listDevices: ExowattPushStore["Service"]["listDevices"] = () =>
    sql<DeviceDbRow>`
      SELECT device_id AS "deviceId", label, apns_token AS "apnsToken", bundle_id AS "bundleId",
        apns_environment AS "apnsEnvironment", enabled
      FROM exowatt_push_devices
      ORDER BY registered_at
    `.pipe(
      Effect.map((rows) =>
        rows.map((row): PushDeviceRow => ({
          ...row,
          apnsEnvironment: row.apnsEnvironment === "sandbox" ? "sandbox" : "production",
          enabled: row.enabled === 1,
        })),
      ),
      Effect.catch(storeError("list devices")),
    );

  const listOverrides: ExowattPushStore["Service"]["listOverrides"] = () =>
    sql<{ scope: string; key: string; delta: number; muted: number }>`
      SELECT scope, key, delta, muted FROM exowatt_push_overrides ORDER BY scope, key
    `.pipe(
      Effect.map((rows) =>
        rows.flatMap((row): ExowattPushOverride[] =>
          row.scope === "type" || row.scope === "project" || row.scope === "thread"
            ? [{ scope: row.scope, key: row.key, delta: row.delta, muted: row.muted === 1 }]
            : [],
        ),
      ),
      Effect.catch(storeError("list level overrides")),
    );

  const setOverride: ExowattPushStore["Service"]["setOverride"] = (scope, key, override, nowIso) =>
    (override === null
      ? sql`DELETE FROM exowatt_push_overrides WHERE scope = ${scope} AND key = ${key}`
      : sql`
          INSERT INTO exowatt_push_overrides (scope, key, delta, muted, updated_at)
          VALUES (${scope}, ${key}, ${override.delta}, ${override.muted ? 1 : 0}, ${nowIso})
          ON CONFLICT (scope, key) DO UPDATE SET
            delta = excluded.delta, muted = excluded.muted, updated_at = excluded.updated_at
        `
    ).pipe(Effect.asVoid, Effect.catch(storeError("save a level override")));

  const appendLog: ExowattPushStore["Service"]["appendLog"] = (entry) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO exowatt_push_log
              (entry_id, created_at, type, thread_id, project_id, level, action, reason, title, body,
               dedupe_key, delivery)
            VALUES (${entry.id}, ${entry.createdAt}, ${entry.type}, ${entry.threadId},
              ${entry.projectId}, ${entry.level}, ${entry.action}, ${entry.reason}, ${entry.title},
              ${entry.body}, ${entry.dedupeKey}, ${entry.delivery})
          `;
          const cutoff = DateTime.formatIso(
            DateTime.subtract(DateTime.makeUnsafe(entry.createdAt), {
              days: PUSH_LOG_RETENTION_DAYS,
            }),
          );
          yield* sql`DELETE FROM exowatt_push_log WHERE created_at < ${cutoff}`;
        }),
      )
      .pipe(Effect.catch(storeError("log a push decision")));

  const listLog: ExowattPushStore["Service"]["listLog"] = (query) =>
    sql<LogDbRow>`
      SELECT entry_id AS "id", created_at AS "createdAt", type, thread_id AS "threadId",
        project_id AS "projectId", level, action, reason, title, body, dedupe_key AS "dedupeKey",
        delivery
      FROM exowatt_push_log
      WHERE ${query.threadId === undefined ? sql`1 = 1` : sql`thread_id = ${query.threadId}`}
        AND ${query.sinceIso === undefined ? sql`1 = 1` : sql`created_at >= ${query.sinceIso}`}
      ORDER BY created_at DESC, rowid DESC
      LIMIT ${query.limit}
    `.pipe(
      Effect.map((rows) =>
        rows.map((row) => ({
          ...row,
          level: (Math.min(5, Math.max(1, row.level)) || 1) as ExowattPushLevel,
          action: row.action as ExowattPushAction,
        })),
      ),
      Effect.catch(storeError("read the push log")),
    );

  return ExowattPushStore.of({
    upsertDevice,
    removeDevices,
    listDevices,
    listOverrides,
    setOverride,
    appendLog,
    listLog,
  });
});

export const layer = Layer.effect(ExowattPushStore, make);
