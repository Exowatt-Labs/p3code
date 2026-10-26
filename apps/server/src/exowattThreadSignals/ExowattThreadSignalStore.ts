/**
 * Exowatt: green/yellow/red thread signals for the experimental Orchestrator.
 *
 * Agents raise signals on their own thread through MCP; the Orchestrator tab
 * subscribes to every open signal in the environment and the orchestrator
 * agent lists and acks them. `subscribe` emits the open set now and again
 * after every change, so one push replaces any polling.
 *
 * Deliberately outside the orchestration v2 event log, like the thread Hub:
 * nothing in a thread's run history depends on it.
 */
import {
  type ExowattThreadSignal,
  ExowattThreadSignalLane,
  type ExowattThreadSignalsAckInput,
  type ExowattThreadSignalsAckResult,
  ExowattThreadSignalsError,
  type ExowattThreadSignalsSnapshot,
  type GenUiSpec,
  parseGenUiSpec,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

/** Open signals one snapshot carries; past this the newest win. */
const MAX_OPEN_SIGNALS = 500;
/** Rows a list that includes acked signals returns, newest first then reordered. */
const MAX_LISTED_SIGNALS = 200;

const SignalRow = Schema.Struct({
  id: Schema.String,
  threadId: ThreadId,
  lane: ExowattThreadSignalLane,
  title: Schema.String,
  detail: Schema.NullOr(Schema.String),
  links: Schema.String,
  ui: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  ackedAt: Schema.NullOr(Schema.String),
});
type SignalRow = typeof SignalRow.Type;

const LinksJson = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeLinks = Schema.decodeUnknownOption(LinksJson);
const encodeLinks = Schema.encodeSync(LinksJson);

const parseLinks = (raw: string): ReadonlyArray<string> =>
  Option.getOrElse(decodeLinks(raw), () => []);

const UiJson = Schema.fromJsonString(Schema.Unknown);
const decodeUiJson = Schema.decodeUnknownOption(UiJson);
const encodeUiJson = Schema.encodeSync(UiJson);

// A stored panel that no longer parses (an older catalog) shows as no panel.
const parseUi = (raw: string | null): GenUiSpec | null => {
  if (raw === null) return null;
  const parsed = Option.map(decodeUiJson(raw), parseGenUiSpec);
  return Option.isSome(parsed) && "spec" in parsed.value ? parsed.value.spec : null;
};

const toSignal = (row: SignalRow): ExowattThreadSignal => ({
  id: row.id,
  threadId: row.threadId,
  lane: row.lane,
  title: row.title,
  detail: row.detail,
  links: parseLinks(row.links),
  ui: parseUi(row.ui),
  createdAt: row.createdAt,
  ackedAt: row.ackedAt,
});

const storeError = (operation: string) => (cause: unknown) =>
  Effect.logWarning("Thread signal store query failed", { operation, cause }).pipe(
    Effect.andThen(
      Effect.fail(
        new ExowattThreadSignalsError({ operation, reason: "the signal store could not be read" }),
      ),
    ),
  );

export interface EmitSignalInput {
  readonly threadId: ThreadId;
  readonly lane: ExowattThreadSignalLane;
  readonly title: string;
  readonly detail?: string | undefined;
  readonly links?: ReadonlyArray<string> | undefined;
  readonly ui?: GenUiSpec | undefined;
}

export interface ListSignalsInput {
  readonly threadId?: ThreadId | undefined;
  readonly lane?: ExowattThreadSignalLane | undefined;
  readonly includeAcked?: boolean | undefined;
}

export class ExowattThreadSignalStore extends Context.Service<
  ExowattThreadSignalStore,
  {
    readonly emit: (
      input: EmitSignalInput,
    ) => Effect.Effect<ExowattThreadSignal, ExowattThreadSignalsError>;
    readonly list: (
      input: ListSignalsInput,
    ) => Effect.Effect<ReadonlyArray<ExowattThreadSignal>, ExowattThreadSignalsError>;
    readonly ack: (
      input: ExowattThreadSignalsAckInput,
    ) => Effect.Effect<ExowattThreadSignalsAckResult, ExowattThreadSignalsError>;
    /** Every open signal now, then again after every change. */
    readonly subscribe: () => Stream.Stream<
      ExowattThreadSignalsSnapshot,
      ExowattThreadSignalsError
    >;
  }
>()("t3/exowattThreadSignals/ExowattThreadSignalStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const crypto = yield* Crypto.Crypto;
  const changes = yield* PubSub.unbounded<void>();

  const listOpenRows = SqlSchema.findAll({
    Request: Schema.Struct({}),
    Result: SignalRow,
    execute: () => sql`
      SELECT * FROM (
        SELECT
          signal_id AS "id", thread_id AS "threadId", lane AS "lane", title AS "title",
          detail AS "detail", links AS "links", ui AS "ui", created_at AS "createdAt",
          acked_at AS "ackedAt",
          rowid AS "seq"
        FROM exowatt_thread_signals
        WHERE acked_at IS NULL
        ORDER BY created_at DESC, rowid DESC
        LIMIT ${MAX_OPEN_SIGNALS}
      ) ORDER BY "createdAt" ASC, "seq" ASC
    `,
  });

  const listAllRows = SqlSchema.findAll({
    Request: Schema.Struct({}),
    Result: SignalRow,
    execute: () => sql`
      SELECT * FROM (
        SELECT
          signal_id AS "id", thread_id AS "threadId", lane AS "lane", title AS "title",
          detail AS "detail", links AS "links", ui AS "ui", created_at AS "createdAt",
          acked_at AS "ackedAt",
          rowid AS "seq"
        FROM exowatt_thread_signals
        ORDER BY created_at DESC, rowid DESC
        LIMIT ${MAX_LISTED_SIGNALS}
      ) ORDER BY "createdAt" ASC, "seq" ASC
    `,
  });

  const openSnapshot = listOpenRows({}).pipe(
    Effect.map((rows) => ({ signals: rows.map(toSignal) })),
    Effect.catch(storeError("subscribe")),
  );

  const emit: ExowattThreadSignalStore["Service"]["emit"] = Effect.fn(
    "ExowattThreadSignalStore.emit",
  )(
    function* (input) {
      const signal: ExowattThreadSignal = {
        id: yield* crypto.randomUUIDv4(),
        threadId: input.threadId,
        lane: input.lane,
        title: input.title,
        detail: input.detail ?? null,
        links: input.links ?? [],
        ui: input.ui ?? null,
        createdAt: DateTime.formatIso(yield* DateTime.now),
        ackedAt: null,
      };
      yield* sql`
      INSERT INTO exowatt_thread_signals (
        signal_id, thread_id, lane, title, detail, links, ui, created_at, acked_at
      ) VALUES (
        ${signal.id}, ${signal.threadId}, ${signal.lane}, ${signal.title},
        ${signal.detail}, ${encodeLinks(signal.links)},
        ${signal.ui === null ? null : encodeUiJson(signal.ui)}, ${signal.createdAt}, NULL
      )
    `;
      yield* PubSub.publish(changes, undefined);
      return signal;
    },
    Effect.catch(storeError("emit")),
  );

  const list: ExowattThreadSignalStore["Service"]["list"] = (input) =>
    (input.includeAcked === true ? listAllRows({}) : listOpenRows({})).pipe(
      Effect.map((rows) =>
        rows
          .map(toSignal)
          .filter(
            (signal) =>
              (input.threadId === undefined || signal.threadId === input.threadId) &&
              (input.lane === undefined || signal.lane === input.lane),
          ),
      ),
      Effect.catch(storeError("list")),
    );

  const ack: ExowattThreadSignalStore["Service"]["ack"] = Effect.fn("ExowattThreadSignalStore.ack")(
    function* (input) {
      const ids = input.ids ?? [];
      if (ids.length === 0 && input.threadId === undefined) return { acked: 0 };
      const now = DateTime.formatIso(yield* DateTime.now);
      const rows = yield* sql<{ readonly id: string }>`
      UPDATE exowatt_thread_signals SET acked_at = ${now}
      WHERE acked_at IS NULL AND (
        thread_id = ${input.threadId ?? null}
        OR signal_id IN (SELECT value FROM json_each(${encodeLinks(ids)}))
      )
      RETURNING signal_id AS "id"
    `;
      if (rows.length > 0) yield* PubSub.publish(changes, undefined);
      return { acked: rows.length };
    },
    Effect.catch(storeError("ack")),
  );

  const subscribe: ExowattThreadSignalStore["Service"]["subscribe"] = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before the first read so a change in between is not lost.
        const subscription = yield* PubSub.subscribe(changes);
        const latest = yield* openSnapshot;
        return Stream.concat(
          Stream.make(latest),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => openSnapshot)),
        );
      }),
    );

  return ExowattThreadSignalStore.of({ emit, list, ack, subscribe });
});

export const layer = Layer.effect(ExowattThreadSignalStore, make);
