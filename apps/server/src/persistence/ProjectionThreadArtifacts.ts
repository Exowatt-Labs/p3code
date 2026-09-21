import {
  type ArtifactRef,
  IsoDateTime,
  NonNegativeInt,
  type ThreadArtifact,
  ThreadArtifactKind,
  ThreadArtifactOrigin,
  type ThreadArtifactProvenance,
  ThreadId,
  TrimmedNonEmptyString,
  isProviderDriverKind,
} from "@t3tools/contracts";
import { THREAD_ARTIFACT_MAX_PER_THREAD } from "@t3tools/shared/threadArtifacts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as SqlSchema from "effect/unstable/sql/SqlSchema";

import { toPersistenceSqlError, type ProjectionRepositoryError } from "./Errors.ts";

/**
 * One row of `projection_thread_artifacts`. Provenance is flattened into
 * columns so revert handling can match on `last_turn_id` in SQL and the
 * "same tool item" rule in `merge` can compare `last_activity_id`.
 */
export const ProjectionThreadArtifactRow = Schema.Struct({
  threadId: ThreadId,
  kind: ThreadArtifactKind,
  artifactKey: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  path: Schema.NullOr(TrimmedNonEmptyString),
  url: Schema.NullOr(TrimmedNonEmptyString),
  server: Schema.NullOr(TrimmedNonEmptyString),
  detail: Schema.NullOr(TrimmedNonEmptyString),
  origin: ThreadArtifactOrigin,
  pinned: Schema.Int,
  count: NonNegativeInt,
  firstSeenAt: IsoDateTime,
  lastSeenAt: IsoDateTime,
  firstTurnId: Schema.NullOr(TrimmedNonEmptyString),
  firstActivityId: Schema.NullOr(TrimmedNonEmptyString),
  firstHarness: Schema.NullOr(TrimmedNonEmptyString),
  lastTurnId: Schema.NullOr(TrimmedNonEmptyString),
  lastActivityId: Schema.NullOr(TrimmedNonEmptyString),
  lastHarness: Schema.NullOr(TrimmedNonEmptyString),
});
export type ProjectionThreadArtifactRow = typeof ProjectionThreadArtifactRow.Type;

/** SELECT list shared by every reader of the table, including ProjectionSnapshotQuery. */
export const PROJECTION_THREAD_ARTIFACT_COLUMNS = `
  thread_id AS "threadId",
  kind,
  artifact_key AS "artifactKey",
  label,
  path,
  url,
  server,
  detail,
  origin,
  pinned,
  count,
  first_seen_at AS "firstSeenAt",
  last_seen_at AS "lastSeenAt",
  first_turn_id AS "firstTurnId",
  first_activity_id AS "firstActivityId",
  first_harness AS "firstHarness",
  last_turn_id AS "lastTurnId",
  last_activity_id AS "lastActivityId",
  last_harness AS "lastHarness"
`;

function provenanceFromColumns(
  turnId: string | null,
  activityId: string | null,
  harness: string | null,
): ThreadArtifactProvenance {
  return {
    ...(turnId !== null ? { turnId: turnId as ThreadArtifactProvenance["turnId"] } : {}),
    ...(activityId !== null ? { activityId } : {}),
    ...(harness !== null && isProviderDriverKind(harness) ? { harness } : {}),
  };
}

export function toThreadArtifact(row: ProjectionThreadArtifactRow): ThreadArtifact {
  return {
    kind: row.kind,
    key: row.artifactKey,
    label: row.label,
    ...(row.path !== null ? { path: row.path } : {}),
    ...(row.url !== null ? { url: row.url } : {}),
    ...(row.server !== null ? { server: row.server } : {}),
    ...(row.detail !== null ? { detail: row.detail } : {}),
    threadId: row.threadId,
    origin: row.origin,
    pinned: row.pinned !== 0,
    count: row.count,
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
    first: provenanceFromColumns(row.firstTurnId, row.firstActivityId, row.firstHarness),
    last: provenanceFromColumns(row.lastTurnId, row.lastActivityId, row.lastHarness),
  };
}

const ThreadIdInput = Schema.Struct({ threadId: ThreadId });

export const MergeProjectionThreadArtifactInput = Schema.Struct({
  threadId: ThreadId,
  ref: Schema.Struct({
    kind: ThreadArtifactKind,
    key: TrimmedNonEmptyString,
    label: TrimmedNonEmptyString,
    path: Schema.optional(TrimmedNonEmptyString),
    url: Schema.optional(TrimmedNonEmptyString),
    server: Schema.optional(TrimmedNonEmptyString),
    detail: Schema.optional(TrimmedNonEmptyString),
  }),
  origin: ThreadArtifactOrigin,
  /** Only honored on insert; `merge` never unpins an existing row. */
  pinned: Schema.Boolean,
  seenAt: IsoDateTime,
  turnId: Schema.NullOr(TrimmedNonEmptyString),
  activityId: Schema.NullOr(TrimmedNonEmptyString),
  harness: Schema.NullOr(TrimmedNonEmptyString),
});
export type MergeProjectionThreadArtifactInput = typeof MergeProjectionThreadArtifactInput.Type;

export const ProjectionThreadArtifactKeyInput = Schema.Struct({
  threadId: ThreadId,
  kind: ThreadArtifactKind,
  key: TrimmedNonEmptyString,
});
export type ProjectionThreadArtifactKeyInput = typeof ProjectionThreadArtifactKeyInput.Type;

const SetPinnedInput = Schema.Struct({
  ...ProjectionThreadArtifactKeyInput.fields,
  pinned: Schema.Int,
});

const DeleteRevertedInput = Schema.Struct({
  threadId: ThreadId,
  keptTurnIds: Schema.Array(TrimmedNonEmptyString),
});

const PruneInput = Schema.Struct({
  threadId: ThreadId,
  max: Schema.Int,
});

export class ProjectionThreadArtifactRepository extends Context.Service<
  ProjectionThreadArtifactRepository,
  {
    /**
     * Upsert with the shared counting rule: a ref seen again from the same
     * tool item (`activityId`) refreshes `last` without bumping `count`.
     * Pinned and origin survive on conflict.
     */
    readonly merge: (
      input: MergeProjectionThreadArtifactInput,
    ) => Effect.Effect<void, ProjectionRepositoryError>;
    readonly listByThreadId: (input: {
      readonly threadId: ThreadId;
    }) => Effect.Effect<ReadonlyArray<ThreadArtifact>, ProjectionRepositoryError>;
    readonly setPinned: (
      input: ProjectionThreadArtifactKeyInput & { readonly pinned: boolean },
    ) => Effect.Effect<void, ProjectionRepositoryError>;
    readonly delete: (
      input: ProjectionThreadArtifactKeyInput,
    ) => Effect.Effect<void, ProjectionRepositoryError>;
    readonly deleteByThreadId: (input: {
      readonly threadId: ThreadId;
    }) => Effect.Effect<void, ProjectionRepositoryError>;
    /** After a revert: drop unpinned agent/system rows whose last sighting was in a discarded turn. */
    readonly deleteRevertedTurns: (input: {
      readonly threadId: ThreadId;
      readonly keptTurnIds: ReadonlyArray<string>;
    }) => Effect.Effect<void, ProjectionRepositoryError>;
    /** Evicts the noisiest unpinned sources once a thread exceeds `max` rows. */
    readonly prune: (input: {
      readonly threadId: ThreadId;
      readonly max?: number;
    }) => Effect.Effect<void, ProjectionRepositoryError>;
  }
>()("t3/persistence/ProjectionThreadArtifacts/ProjectionThreadArtifactRepository") {}

/** @public Service construction is part of the canonical Effect module API. */
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const mergeRow = SqlSchema.void({
    Request: MergeProjectionThreadArtifactInput,
    execute: (input) => sql`
      INSERT INTO projection_thread_artifacts (
        thread_id, kind, artifact_key, label, path, url, server, detail,
        origin, pinned, count, first_seen_at, last_seen_at,
        first_turn_id, first_activity_id, first_harness,
        last_turn_id, last_activity_id, last_harness
      )
      VALUES (
        ${input.threadId}, ${input.ref.kind}, ${input.ref.key}, ${input.ref.label},
        ${input.ref.path ?? null}, ${input.ref.url ?? null}, ${input.ref.server ?? null},
        ${input.ref.detail ?? null}, ${input.origin}, ${input.pinned ? 1 : 0}, 1,
        ${input.seenAt}, ${input.seenAt},
        ${input.turnId}, ${input.activityId}, ${input.harness},
        ${input.turnId}, ${input.activityId}, ${input.harness}
      )
      ON CONFLICT (thread_id, kind, artifact_key) DO UPDATE SET
        label = excluded.label,
        path = COALESCE(excluded.path, projection_thread_artifacts.path),
        url = COALESCE(excluded.url, projection_thread_artifacts.url),
        server = COALESCE(excluded.server, projection_thread_artifacts.server),
        detail = COALESCE(excluded.detail, projection_thread_artifacts.detail),
        count = CASE
          WHEN projection_thread_artifacts.last_activity_id IS NOT NULL
            AND projection_thread_artifacts.last_activity_id = excluded.last_activity_id
          THEN projection_thread_artifacts.count
          ELSE projection_thread_artifacts.count + 1
        END,
        last_seen_at = MAX(projection_thread_artifacts.last_seen_at, excluded.last_seen_at),
        last_turn_id = excluded.last_turn_id,
        last_activity_id = excluded.last_activity_id,
        last_harness = excluded.last_harness
    `,
  });

  const listRows = SqlSchema.findAll({
    Request: ThreadIdInput,
    Result: ProjectionThreadArtifactRow,
    execute: ({ threadId }) => sql`
      SELECT ${sql.literal(PROJECTION_THREAD_ARTIFACT_COLUMNS)}
      FROM projection_thread_artifacts
      WHERE thread_id = ${threadId}
      ORDER BY pinned DESC, last_seen_at DESC, kind ASC, artifact_key ASC
    `,
  });

  const setPinnedRow = SqlSchema.void({
    Request: SetPinnedInput,
    execute: ({ threadId, kind, key, pinned }) => sql`
      UPDATE projection_thread_artifacts
      SET pinned = ${pinned}
      WHERE thread_id = ${threadId} AND kind = ${kind} AND artifact_key = ${key}
    `,
  });

  const deleteRow = SqlSchema.void({
    Request: ProjectionThreadArtifactKeyInput,
    execute: ({ threadId, kind, key }) => sql`
      DELETE FROM projection_thread_artifacts
      WHERE thread_id = ${threadId} AND kind = ${kind} AND artifact_key = ${key}
    `,
  });

  const deleteRows = SqlSchema.void({
    Request: ThreadIdInput,
    execute: ({ threadId }) => sql`
      DELETE FROM projection_thread_artifacts WHERE thread_id = ${threadId}
    `,
  });

  const deleteRevertedRows = SqlSchema.void({
    Request: DeleteRevertedInput,
    execute: ({ threadId, keptTurnIds }) => sql`
      DELETE FROM projection_thread_artifacts
      WHERE thread_id = ${threadId}
        AND pinned = 0
        AND origin <> 'user'
        AND last_turn_id IS NOT NULL
        AND ${
          keptTurnIds.length === 0
            ? sql.literal("1 = 1")
            : sql`last_turn_id NOT IN ${sql.in(keptTurnIds)}`
        }
    `,
  });

  // Same order as `evictionOrder` in @t3tools/shared/threadArtifacts.
  const pruneRows = SqlSchema.void({
    Request: PruneInput,
    execute: ({ threadId, max }) => sql`
      DELETE FROM projection_thread_artifacts
      WHERE thread_id = ${threadId}
        AND rowid IN (
          SELECT rowid FROM projection_thread_artifacts
          WHERE thread_id = ${threadId} AND pinned = 0 AND origin <> 'user'
          ORDER BY
            CASE kind
              WHEN 'file-read' THEN 0
              WHEN 'web-search' THEN 1
              WHEN 'url-fetch' THEN 2
              WHEN 'mcp-tool' THEN 3
              WHEN 'skill' THEN 4
              WHEN 'subagent' THEN 5
              WHEN 'file-output' THEN 6
              WHEN 'preview' THEN 7
              WHEN 'attachment' THEN 8
              ELSE 9
            END ASC,
            last_seen_at ASC
          LIMIT MAX(0, (
            SELECT COUNT(*) FROM projection_thread_artifacts WHERE thread_id = ${threadId}
          ) - ${max})
        )
    `,
  });

  const merge: ProjectionThreadArtifactRepository["Service"]["merge"] = (input) =>
    mergeRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("ProjectionThreadArtifactRepository.merge:query")),
    );

  const listByThreadId: ProjectionThreadArtifactRepository["Service"]["listByThreadId"] = (input) =>
    listRows(input).pipe(
      Effect.map((rows) => rows.map(toThreadArtifact)),
      Effect.mapError(
        toPersistenceSqlError("ProjectionThreadArtifactRepository.listByThreadId:query"),
      ),
    );

  const setPinned: ProjectionThreadArtifactRepository["Service"]["setPinned"] = (input) =>
    setPinnedRow({ ...input, pinned: input.pinned ? 1 : 0 }).pipe(
      Effect.mapError(toPersistenceSqlError("ProjectionThreadArtifactRepository.setPinned:query")),
    );

  const deleteArtifact: ProjectionThreadArtifactRepository["Service"]["delete"] = (input) =>
    deleteRow(input).pipe(
      Effect.mapError(toPersistenceSqlError("ProjectionThreadArtifactRepository.delete:query")),
    );

  const deleteByThreadId: ProjectionThreadArtifactRepository["Service"]["deleteByThreadId"] = (
    input,
  ) =>
    deleteRows(input).pipe(
      Effect.mapError(
        toPersistenceSqlError("ProjectionThreadArtifactRepository.deleteByThreadId:query"),
      ),
    );

  const deleteRevertedTurns: ProjectionThreadArtifactRepository["Service"]["deleteRevertedTurns"] =
    (input) =>
      deleteRevertedRows(input).pipe(
        Effect.mapError(
          toPersistenceSqlError("ProjectionThreadArtifactRepository.deleteRevertedTurns:query"),
        ),
      );

  const prune: ProjectionThreadArtifactRepository["Service"]["prune"] = (input) =>
    pruneRows({ threadId: input.threadId, max: input.max ?? THREAD_ARTIFACT_MAX_PER_THREAD }).pipe(
      Effect.mapError(toPersistenceSqlError("ProjectionThreadArtifactRepository.prune:query")),
    );

  return {
    merge,
    listByThreadId,
    setPinned,
    delete: deleteArtifact,
    deleteByThreadId,
    deleteRevertedTurns,
    prune,
  } satisfies ProjectionThreadArtifactRepository["Service"];
});

export const layer = Layer.effect(ProjectionThreadArtifactRepository, make);

/** Build a merge input from a ref; shared by the projector's event cases. */
export function mergeInput(input: {
  readonly threadId: ThreadId;
  readonly ref: ArtifactRef;
  readonly origin: ThreadArtifact["origin"];
  readonly pinned?: boolean;
  readonly seenAt: string;
  readonly turnId?: string | null;
  readonly activityId?: string | null;
  readonly harness?: string | null;
}): MergeProjectionThreadArtifactInput {
  return {
    threadId: input.threadId,
    ref: input.ref,
    origin: input.origin,
    pinned: input.pinned ?? false,
    seenAt: input.seenAt,
    turnId: input.turnId ?? null,
    activityId: input.activityId ?? null,
    harness: input.harness ?? null,
  };
}
