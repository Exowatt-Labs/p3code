import type {
  ArtifactRef,
  OrchestrationCheckpointFile,
  ThreadArtifact,
  ThreadArtifactKind,
  ThreadArtifactOrigin,
  ThreadArtifactProvenance,
  ThreadId,
  ThreadPullRequestKey,
} from "@t3tools/contracts";
import { isThreadArtifactOutputKind } from "@t3tools/contracts";

/**
 * Thread artifacts: pure derivation of what a tool item produced (outputs) or
 * consulted (sources). Adapters call `extractArtifactRefs` when they emit a
 * tool item so `payload.refs` is typed at the source; the server projector and
 * the client reducer call it again on persisted activities so threads recorded
 * before adapters emitted refs backfill from their legacy `data` shapes. Both
 * then fold refs into rows with `mergeArtifactRefs`, which is the single
 * definition of "count" and "first/last seen" so the live client view and the
 * projected table converge on the same numbers.
 */

/** Rows a thread keeps before the noisiest sources are evicted. */
export const THREAD_ARTIFACT_MAX_PER_THREAD = 500;

const MAX_REFS_PER_ITEM = 24;
const MAX_COMMAND_READ_REFS = 4;
const MAX_LABEL_CHARS = 120;

export interface ExtractArtifactRefsInput {
  readonly itemType?: string | null | undefined;
  readonly data?: unknown;
  readonly title?: string | null | undefined;
  readonly detail?: string | null | undefined;
  /** Adapter-emitted refs win over any heuristic. */
  readonly refs?: ReadonlyArray<ArtifactRef> | null | undefined;
  readonly harness?: string | null | undefined;
  /** Runtime item id of the tool call; seeds subagent keys when nothing better exists. */
  readonly toolCallId?: string | null | undefined;
  /** Resolved subagent identity (Claude task id) for a spawn tool. */
  readonly subagentId?: string | null | undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function truncateLabel(value: string): string {
  return value.length <= MAX_LABEL_CHARS ? value : `${value.slice(0, MAX_LABEL_CHARS - 1)}…`;
}

function normalizePath(value: string | undefined): string | undefined {
  const trimmed = asTrimmedString(value);
  if (!trimmed) return undefined;
  const collapsed = trimmed.replace(/^\.\/(?=.)/u, "");
  return collapsed.length > 1 ? collapsed.replace(/\/+$/u, "") : collapsed;
}

function parseHttpUrl(value: unknown): URL | undefined {
  const trimmed = asTrimmedString(value);
  if (!trimmed || trimmed.length > 4096) return undefined;
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:" ? url : undefined;
  } catch {
    return undefined;
  }
}

function urlLabel(url: URL): string {
  const path = url.pathname === "/" ? "" : url.pathname;
  return truncateLabel(`${url.host}${path}`);
}

export function artifactKey(ref: Pick<ArtifactRef, "kind" | "key">): string {
  return `${ref.kind}\u0000${ref.key}`;
}

function fileRef(kind: "file-output" | "file-read", rawPath: unknown): ArtifactRef | undefined {
  const path = normalizePath(asTrimmedString(rawPath));
  if (!path) return undefined;
  // Last non-empty segment; `pop()` rather than `findLast`, which Hermes lacks.
  const label =
    path
      .replace(/[\\/]+$/u, "")
      .split(/[\\/]/u)
      .pop() || path;
  return { kind, key: path, label: truncateLabel(label), path };
}

function urlFetchRef(rawUrl: unknown): ArtifactRef | undefined {
  const url = parseHttpUrl(rawUrl);
  return url
    ? { kind: "url-fetch", key: url.href, label: urlLabel(url), url: url.href }
    : undefined;
}

function webSearchRef(rawQuery: unknown): ArtifactRef | undefined {
  const query = asTrimmedString(rawQuery);
  if (!query) return undefined;
  return {
    kind: "web-search",
    key: `search:${query.toLowerCase()}`,
    label: truncateLabel(query),
    detail: truncateLabel(query),
  };
}

function skillRef(rawName: unknown): ArtifactRef | undefined {
  const name = asTrimmedString(rawName);
  if (!name) return undefined;
  return { kind: "skill", key: name, label: truncateLabel(name), detail: name };
}

function subagentRef(input: {
  readonly id: string | undefined;
  readonly label: string | undefined;
  readonly role: string | undefined;
}): ArtifactRef | undefined {
  const key = asTrimmedString(input.id) ?? asTrimmedString(input.label);
  if (!key) return undefined;
  const label = asTrimmedString(input.label) ?? asTrimmedString(input.role) ?? "Subagent";
  const role = asTrimmedString(input.role);
  return {
    kind: "subagent",
    key,
    label: truncateLabel(label),
    ...(role ? { detail: truncateLabel(role) } : {}),
  };
}

const PREVIEW_SERVER = /^(?:t3[-_]?code|p3[-_]?code)$/iu;

/**
 * `mcp__server__tool` (Claude, OpenCode) or a Codex `{server, tool}` pair. The
 * in-app preview browser is an MCP server too; opening or navigating it is an
 * output (the page the agent left on screen), everything else it does is an
 * interaction we do not index.
 */
function mcpRefs(server: string, tool: string, args: Record<string, unknown> | undefined) {
  if (PREVIEW_SERVER.test(server) && tool.startsWith("preview_")) {
    if (tool !== "preview_open" && tool !== "preview_navigate") return [];
    const url = parseHttpUrl(args?.url);
    return [
      url
        ? { kind: "preview" as const, key: url.href, label: urlLabel(url), url: url.href }
        : { kind: "preview" as const, key: "preview", label: "Preview" },
    ];
  }
  return [
    {
      kind: "mcp-tool" as const,
      key: `${server}/${tool}`,
      label: truncateLabel(`${server} · ${tool}`),
      server,
      detail: tool,
    },
  ];
}

const MCP_TOOL_NAME = /^mcp__([^_](?:.*?[^_])?)__(.+)$/u;

/** Paths named in an apply_patch body (`*** Update File: path`, `*** Add File: path`). */
function applyPatchPaths(patch: unknown): ReadonlyArray<string> {
  const text = asTrimmedString(patch);
  if (!text) return [];
  const paths: string[] = [];
  for (const match of text.matchAll(/^\*\*\* (?:Add|Update) File: (.+)$/gmu)) {
    const path = asTrimmedString(match[1]);
    if (path) paths.push(path);
  }
  return paths;
}

const WRITE_TOOLS = new Set([
  "write",
  "edit",
  "multiedit",
  "notebookedit",
  "create_file",
  "write_file",
  "edit_file",
  "str_replace_editor",
  "str_replace_based_edit_tool",
  "apply_patch",
  "patch",
]);
const READ_TOOLS = new Set(["read", "read_file", "view", "cat", "notebookread"]);
const FETCH_TOOLS = new Set(["webfetch", "web_fetch", "fetch", "fetch_url", "http_get"]);
const SEARCH_TOOLS = new Set(["websearch", "web_search", "search_web"]);
const SUBAGENT_TOOLS = new Set(["task", "agent", "subagent", "spawn_agent", "spawnagent"]);

/**
 * Claude (`{toolName, input, result}`), Phi (`{toolName, args, result}`) and
 * OpenCode (`{tool, state: {input}}`) all name the tool and hand over its
 * input; only the field names differ.
 */
function refsFromNamedTool(input: {
  readonly toolName: string;
  readonly args: Record<string, unknown> | undefined;
  readonly itemType: string | undefined;
  readonly toolCallId: string | undefined;
  readonly subagentId: string | undefined;
}): ReadonlyArray<ArtifactRef> {
  const { toolName, args } = input;
  const mcp = MCP_TOOL_NAME.exec(toolName);
  if (mcp) {
    return mcpRefs(mcp[1]!, mcp[2]!, args);
  }
  const normalized = toolName.toLowerCase().replace(/[\s-]+/gu, "_");
  const pathArg = args?.file_path ?? args?.path ?? args?.notebook_path ?? args?.filePath;

  if (WRITE_TOOLS.has(normalized)) {
    const refs: ArtifactRef[] = [];
    const direct = fileRef("file-output", pathArg);
    if (direct) refs.push(direct);
    for (const path of applyPatchPaths(args?.patch ?? args?.input)) {
      const ref = fileRef("file-output", path);
      if (ref) refs.push(ref);
    }
    return refs;
  }
  if (READ_TOOLS.has(normalized)) {
    const ref = fileRef("file-read", pathArg);
    return ref ? [ref] : [];
  }
  if (FETCH_TOOLS.has(normalized)) {
    const ref = urlFetchRef(args?.url);
    return ref ? [ref] : [];
  }
  if (SEARCH_TOOLS.has(normalized)) {
    const ref = webSearchRef(args?.query);
    return ref ? [ref] : [];
  }
  if (normalized === "skill") {
    const ref = skillRef(args?.skill ?? args?.name);
    return ref ? [ref] : [];
  }
  if (SUBAGENT_TOOLS.has(normalized) || input.itemType === "collab_agent_tool_call") {
    // Spawns are indexed from their `task.started` activity (see
    // `artifactRefFromTaskStarted`), which every spawning harness emits. The
    // tool item only contributes once the adapter resolved the same task id,
    // so both paths land on one row instead of two.
    if (input.subagentId === undefined) return [];
    const description = asTrimmedString(args?.description);
    const prompt = asTrimmedString(args?.prompt ?? args?.task);
    const ref = subagentRef({
      id: input.subagentId,
      label: description ?? (prompt ? prompt.slice(0, 80) : undefined),
      role: asTrimmedString(args?.subagent_type ?? args?.agent ?? args?.type ?? args?.role),
    });
    return ref ? [ref] : [];
  }
  if (input.itemType === "file_change") {
    const ref = fileRef("file-output", pathArg);
    return ref ? [ref] : [];
  }
  if (input.itemType === "web_search") {
    const fetch = urlFetchRef(args?.url);
    if (fetch) return [fetch];
    const search = webSearchRef(args?.query);
    return search ? [search] : [];
  }
  return [];
}

/** Codex app-server v2 items ride along whole under `data.item`. */
function refsFromCodexItem(item: Record<string, unknown>): ReadonlyArray<ArtifactRef> {
  switch (item.type) {
    case "fileChange": {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const refs: ArtifactRef[] = [];
      for (const change of changes) {
        const record = asRecord(change);
        if (!record) continue;
        // app-server v2 encodes the kind as `{type: "add" | "update" | "delete"}`.
        const kind = asTrimmedString(record.kind) ?? asTrimmedString(asRecord(record.kind)?.type);
        if (kind === "delete") continue;
        const ref = fileRef("file-output", record.path);
        if (ref) refs.push(ref);
      }
      return refs;
    }
    case "mcpToolCall": {
      const server = asTrimmedString(item.server);
      const tool = asTrimmedString(item.tool);
      return server && tool ? mcpRefs(server, tool, asRecord(item.arguments)) : [];
    }
    case "webSearch": {
      const action = asRecord(item.action);
      const fetch = urlFetchRef(action?.url);
      if (fetch) return [fetch];
      const refs: ArtifactRef[] = [];
      const query = webSearchRef(item.query ?? action?.query);
      if (query) refs.push(query);
      if (Array.isArray(action?.queries)) {
        for (const entry of action.queries) {
          const ref = webSearchRef(entry);
          if (ref) refs.push(ref);
        }
      }
      return refs;
    }
    case "imageView": {
      const ref = fileRef("file-read", item.path);
      return ref ? [ref] : [];
    }
    case "commandExecution": {
      // Codex classifies shell commands it understands (`cat`, `sed -n`, …)
      // into `commandActions`; `read` carries the file. `search`/`listFiles`
      // are workspace navigation and `unknown` (redirects, pipes) is left alone.
      const actions = Array.isArray(item.commandActions) ? item.commandActions : [];
      const refs: ArtifactRef[] = [];
      for (const action of actions) {
        const record = asRecord(action);
        if (record?.type !== "read") continue;
        const ref = fileRef("file-read", record.path);
        if (ref) refs.push(ref);
        if (refs.length >= MAX_COMMAND_READ_REFS) break;
      }
      return refs;
    }
    // Codex spawns (`collabAgentToolCall`) and `wait` calls are indexed from
    // their `task.started` activity instead; see `artifactRefFromTaskStarted`.
    default:
      return [];
  }
}

/**
 * ACP (Cursor, Grok, Antigravity) tool calls carry a `kind`, the raw input and
 * structured `locations`. `search` doubles as workspace grep, so it only counts
 * as a web search when the title says so.
 */
function refsFromAcpToolCall(input: {
  readonly data: Record<string, unknown>;
  readonly title: string | undefined;
}): ReadonlyArray<ArtifactRef> {
  const { data } = input;
  const title = asTrimmedString(input.title);
  const rawInput = asRecord(data.rawInput);
  const mcp = title ? MCP_TOOL_NAME.exec(title) : null;
  if (mcp) {
    return mcpRefs(mcp[1]!, mcp[2]!, rawInput);
  }
  const kind = asTrimmedString(data.kind);
  const locationPaths: unknown[] = [];
  if (Array.isArray(data.locations)) {
    for (const location of data.locations) {
      locationPaths.push(asRecord(location)?.path);
    }
  }
  const pathCandidates =
    locationPaths.length > 0
      ? locationPaths
      : [rawInput?.path ?? rawInput?.file_path ?? rawInput?.filePath ?? rawInput?.target_file];
  const fileRefs = (fileKind: "file-output" | "file-read") => {
    const refs: ArtifactRef[] = [];
    for (const candidate of pathCandidates) {
      const ref = fileRef(fileKind, candidate);
      if (ref) refs.push(ref);
    }
    return refs;
  };
  switch (kind) {
    case "edit":
    case "move":
      return fileRefs("file-output");
    case "read":
      return fileRefs("file-read");
    case "fetch": {
      const ref = urlFetchRef(rawInput?.url);
      return ref ? [ref] : [];
    }
    case "search": {
      const fetch = urlFetchRef(rawInput?.url);
      if (fetch) return [fetch];
      if (title && /\bweb\b|internet|online/iu.test(title)) {
        const ref = webSearchRef(rawInput?.query ?? rawInput?.search_term);
        return ref ? [ref] : [];
      }
      return [];
    }
    default:
      return [];
  }
}

function dedupeRefs(refs: ReadonlyArray<ArtifactRef>): ReadonlyArray<ArtifactRef> {
  const seen = new Set<string>();
  const result: ArtifactRef[] = [];
  for (const ref of refs) {
    const key = artifactKey(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(ref);
    if (result.length >= MAX_REFS_PER_ITEM) break;
  }
  return result;
}

/**
 * Typed artifact references for one tool item. Prefers adapter-emitted `refs`;
 * otherwise recognizes each harness's legacy `data` shape.
 */
export function extractArtifactRefs(input: ExtractArtifactRefsInput): ReadonlyArray<ArtifactRef> {
  if (input.refs && input.refs.length > 0) {
    return dedupeRefs(input.refs);
  }
  const data = asRecord(input.data);
  if (!data) return [];
  const itemType = asTrimmedString(input.itemType);
  const toolCallId = asTrimmedString(input.toolCallId) ?? asTrimmedString(data.toolCallId);
  const subagentId = asTrimmedString(input.subagentId);

  const codexItem = asRecord(data.item);
  if (codexItem && typeof codexItem.type === "string") {
    return dedupeRefs(refsFromCodexItem(codexItem));
  }

  const toolName = asTrimmedString(data.toolName) ?? asTrimmedString(data.tool);
  if (toolName) {
    const state = asRecord(data.state);
    const args = asRecord(data.input) ?? asRecord(data.args) ?? asRecord(state?.input);
    return dedupeRefs(refsFromNamedTool({ toolName, args, itemType, toolCallId, subagentId }));
  }

  if ("kind" in data || "rawInput" in data || "locations" in data || toolCallId !== undefined) {
    return dedupeRefs(
      refsFromAcpToolCall({ data, title: input.title ?? asTrimmedString(data.title) }),
    );
  }
  return [];
}

/**
 * A spawned subagent, from the `task.started` activity every spawning harness
 * emits (Claude `Task`, Codex `spawnAgent`, Phi `subagent`). Background tasks
 * (`agentKind: "background"`) are shell jobs, not agents, and are skipped.
 * Keyed by Codex's `agentPath` when present, else the task id, which for
 * Claude equals the id its tool item resolves to.
 */
export function artifactRefFromTaskStarted(payload: unknown): ArtifactRef | undefined {
  const record = asRecord(payload);
  if (!record || record.agentKind !== "agent") return undefined;
  return subagentRef({
    id: asTrimmedString(record.agentPath) ?? asTrimmedString(record.taskId),
    label:
      asTrimmedString(record.title) ??
      asTrimmedString(record.role) ??
      asTrimmedString(record.detail),
    role: asTrimmedString(record.role),
  });
}

/** Provenance id for a task spawn: the spawning tool call when known, so the tool row counts once. */
export function taskStartedActivityId(payload: unknown): string | undefined {
  const record = asRecord(payload);
  return asTrimmedString(record?.toolUseId) ?? asTrimmedString(record?.taskId);
}

/** Files a turn checkpoint recorded as changed: the authoritative outputs of that turn. */
export function artifactRefFromCheckpointFile(
  file: Pick<OrchestrationCheckpointFile, "path" | "kind">,
): ArtifactRef | undefined {
  if (file.kind === "deleted" || file.kind === "delete") return undefined;
  return fileRef("file-output", file.path);
}

export function pullRequestArtifactKey(key: ThreadPullRequestKey): string {
  return `${key.host.toLowerCase()}/${key.repository.toLowerCase()}#${key.number}`;
}

export function artifactRefFromPullRequestLink(
  link: ThreadPullRequestKey & { readonly url: string },
): ArtifactRef {
  return {
    kind: "pull-request",
    key: pullRequestArtifactKey(link),
    label: `${link.repository}#${link.number}`,
    url: link.url,
  };
}

export interface MergeArtifactRefsContext {
  readonly threadId: ThreadId;
  readonly seenAt: string;
  readonly origin?: ThreadArtifactOrigin;
  /**
   * `activityId` should identify the tool item (its tool call id), not the
   * lifecycle row: a started and a completed row for the same call then
   * count once, and a repeated checkpoint for one turn does not inflate files.
   */
  readonly provenance?: ThreadArtifactProvenance;
}

function laterIso(left: string, right: string): string {
  return right > left ? right : left;
}

/**
 * Folds refs into the thread's artifact rows: new refs become rows, known
 * refs bump `count` and `last` unless they come from the same tool item.
 * Pure and order-stable so the client reducer and the projector agree.
 */
export function mergeArtifactRefs(
  existing: ReadonlyArray<ThreadArtifact>,
  refs: ReadonlyArray<ArtifactRef>,
  context: MergeArtifactRefsContext,
): ReadonlyArray<ThreadArtifact> {
  if (refs.length === 0) return existing;
  const provenance = context.provenance ?? {};
  const origin = context.origin ?? "agent";
  const byKey = new Map(existing.map((artifact) => [artifactKey(artifact), artifact] as const));
  let changed = false;
  for (const ref of refs) {
    const key = artifactKey(ref);
    const current = byKey.get(key);
    if (current === undefined) {
      byKey.set(key, {
        ...ref,
        threadId: context.threadId,
        origin,
        pinned: false,
        count: 1,
        firstSeenAt: context.seenAt,
        lastSeenAt: context.seenAt,
        first: provenance,
        last: provenance,
      });
      changed = true;
      continue;
    }
    const sameItem =
      provenance.activityId !== undefined && current.last.activityId === provenance.activityId;
    byKey.set(key, {
      ...current,
      label: ref.label,
      ...(ref.path !== undefined ? { path: ref.path } : {}),
      ...(ref.url !== undefined ? { url: ref.url } : {}),
      ...(ref.server !== undefined ? { server: ref.server } : {}),
      ...(ref.detail !== undefined ? { detail: ref.detail } : {}),
      count: sameItem ? current.count : current.count + 1,
      lastSeenAt: laterIso(current.lastSeenAt, context.seenAt),
      last: provenance,
    });
    changed = true;
  }
  return changed ? Array.from(byKey.values()) : existing;
}

/** Eviction order once a thread is over the cap: noisiest unpinned sources first, outputs last. */
const EVICTION_RANK: Readonly<Record<ThreadArtifactKind, number>> = {
  "file-read": 0,
  "web-search": 1,
  "url-fetch": 2,
  "mcp-tool": 3,
  skill: 4,
  subagent: 5,
  "file-output": 6,
  preview: 7,
  attachment: 8,
  "pull-request": 9,
};

export function evictionOrder(left: ThreadArtifact, right: ThreadArtifact): number {
  const rank = EVICTION_RANK[left.kind] - EVICTION_RANK[right.kind];
  if (rank !== 0) return rank;
  return left.lastSeenAt < right.lastSeenAt ? -1 : left.lastSeenAt > right.lastSeenAt ? 1 : 0;
}

/** Keeps the thread under `max` rows; pinned and user-added rows are never evicted. */
export function capThreadArtifacts(
  artifacts: ReadonlyArray<ThreadArtifact>,
  max: number = THREAD_ARTIFACT_MAX_PER_THREAD,
): ReadonlyArray<ThreadArtifact> {
  if (artifacts.length <= max) return artifacts;
  const evictable = artifacts
    .filter((artifact) => !artifact.pinned && artifact.origin !== "user")
    .sort(evictionOrder);
  const drop = new Set<string>();
  for (const artifact of evictable) {
    if (artifacts.length - drop.size <= max) break;
    drop.add(artifactKey(artifact));
  }
  return drop.size === 0 ? artifacts : artifacts.filter((a) => !drop.has(artifactKey(a)));
}

export function isThreadArtifactOutput(artifact: Pick<ArtifactRef, "kind">): boolean {
  return isThreadArtifactOutputKind(artifact.kind);
}

/** Split into the two groups every surface renders. */
export function groupThreadArtifacts(artifacts: ReadonlyArray<ThreadArtifact>): {
  readonly outputs: ReadonlyArray<ThreadArtifact>;
  readonly sources: ReadonlyArray<ThreadArtifact>;
} {
  const outputs: ThreadArtifact[] = [];
  const sources: ThreadArtifact[] = [];
  for (const artifact of artifacts) {
    (isThreadArtifactOutputKind(artifact.kind) ? outputs : sources).push(artifact);
  }
  return { outputs, sources };
}
