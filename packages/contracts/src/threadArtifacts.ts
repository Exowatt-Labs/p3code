import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  NonNegativeInt,
  ThreadId,
  TrimmedNonEmptyString,
  TurnId,
} from "./baseSchemas.ts";
import { ProviderDriverKind } from "./providerInstance.ts";

/**
 * Thread artifacts: the durable, typed index of what a thread produced
 * (outputs) and what it consulted (sources). Projected server-side from
 * completed tool items, checkpoint diffs, linked pull requests and user pins,
 * so every harness contributes through one shape and clients never have to
 * scrape driver-specific tool payloads.
 */
export const ThreadArtifactKind = Schema.Literals([
  // Outputs
  "file-output",
  "pull-request",
  "preview",
  "attachment",
  // Sources
  "file-read",
  "url-fetch",
  "web-search",
  "mcp-tool",
  "skill",
  "subagent",
]);
export type ThreadArtifactKind = typeof ThreadArtifactKind.Type;

export const THREAD_ARTIFACT_OUTPUT_KINDS: ReadonlyArray<ThreadArtifactKind> = [
  "file-output",
  "pull-request",
  "preview",
  "attachment",
];

export const THREAD_ARTIFACT_SOURCE_KINDS: ReadonlyArray<ThreadArtifactKind> = [
  "file-read",
  "url-fetch",
  "web-search",
  "mcp-tool",
  "skill",
  "subagent",
];

export const ThreadArtifactOrigin = Schema.Literals(["agent", "user", "system"]);
export type ThreadArtifactOrigin = typeof ThreadArtifactOrigin.Type;

/**
 * A single reference extracted from one tool item at emission time. Adapters
 * attach these to `ItemLifecyclePayload.refs`; the shared extractor derives
 * them from legacy `data` payloads when an adapter did not.
 */
export const ArtifactRef = Schema.Struct({
  kind: ThreadArtifactKind,
  /** Stable identity within a thread: path, URL, `server/tool`, PR url, etc. */
  key: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  /** Workspace-relative or absolute path for file kinds. */
  path: Schema.optional(TrimmedNonEmptyString),
  /** Absolute URL for url/web/preview/pull-request kinds. */
  url: Schema.optional(TrimmedNonEmptyString),
  /** MCP server name for `mcp-tool`. */
  server: Schema.optional(TrimmedNonEmptyString),
  /** Tool name for `mcp-tool`, query for `web-search`, skill name for `skill`. */
  detail: Schema.optional(TrimmedNonEmptyString),
});
export type ArtifactRef = typeof ArtifactRef.Type;

export const ThreadArtifactProvenance = Schema.Struct({
  turnId: Schema.optional(TurnId),
  activityId: Schema.optional(TrimmedNonEmptyString),
  harness: Schema.optional(ProviderDriverKind),
});
export type ThreadArtifactProvenance = typeof ThreadArtifactProvenance.Type;

export const ThreadArtifact = Schema.Struct({
  ...ArtifactRef.fields,
  threadId: ThreadId,
  origin: ThreadArtifactOrigin,
  pinned: Schema.Boolean,
  /** How many tool items referenced this artifact. */
  count: NonNegativeInt,
  firstSeenAt: IsoDateTime,
  lastSeenAt: IsoDateTime,
  first: ThreadArtifactProvenance,
  last: ThreadArtifactProvenance,
});
export type ThreadArtifact = typeof ThreadArtifact.Type;

export const isThreadArtifactOutputKind = (kind: ThreadArtifactKind): boolean =>
  THREAD_ARTIFACT_OUTPUT_KINDS.includes(kind);
