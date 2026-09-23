/**
 * Grouping and export logic for the thread Hub surface.
 *
 * Pure on purpose: the panel renders this model directly, so the expensive
 * part (bucketing an artifact list that grows for the life of a thread) is a
 * memoizable function of `thread.artifacts` and the turn filter rather than
 * work spread across component bodies.
 */
import type { ThreadArtifact, TurnId } from "@t3tools/contracts";

export type HubTurnFilter = "all" | "current";

export type HubFileGroupId = "documents" | "images" | "code" | "other";

export interface HubFileGroup {
  readonly id: HubFileGroupId;
  readonly label: string;
  readonly artifacts: readonly ThreadArtifact[];
}

export interface HubMcpToolEntry {
  readonly tool: string;
  readonly count: number;
  readonly artifact: ThreadArtifact;
}

export interface HubMcpServerGroup {
  readonly server: string;
  readonly count: number;
  readonly pinned: boolean;
  readonly tools: readonly HubMcpToolEntry[];
}

export interface HubOutputs {
  readonly files: readonly HubFileGroup[];
  readonly pullRequests: readonly ThreadArtifact[];
  readonly previews: readonly ThreadArtifact[];
  readonly attachments: readonly ThreadArtifact[];
  readonly total: number;
}

export interface HubSources {
  readonly links: readonly ThreadArtifact[];
  readonly searches: readonly ThreadArtifact[];
  readonly mcpServers: readonly HubMcpServerGroup[];
  readonly skills: readonly ThreadArtifact[];
  readonly fileReads: readonly ThreadArtifact[];
  readonly subagents: readonly ThreadArtifact[];
  readonly total: number;
}

export interface HubModel {
  readonly outputs: HubOutputs;
  readonly sources: HubSources;
  /** Artifacts in the model after the turn filter. */
  readonly total: number;
  /** Artifacts before the turn filter, so "This turn" can say it hid things. */
  readonly totalAllTurns: number;
}

const FILE_GROUP_LABELS: Record<HubFileGroupId, string> = {
  documents: "Documents",
  images: "Images",
  code: "Code",
  other: "Other files",
};

/** Render order for the file groups; empty groups are dropped. */
const FILE_GROUP_ORDER: readonly HubFileGroupId[] = ["code", "documents", "images", "other"];

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "avif",
  "bmp",
  "ico",
  "heic",
  "tif",
  "tiff",
]);

const DOCUMENT_EXTENSIONS = new Set([
  "md",
  "mdx",
  "txt",
  "pdf",
  "rtf",
  "doc",
  "docx",
  "odt",
  "csv",
  "tsv",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "log",
]);

const CODE_EXTENSIONS = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "mts",
  "cts",
  "py",
  "rb",
  "go",
  "rs",
  "java",
  "kt",
  "kts",
  "swift",
  "c",
  "h",
  "cc",
  "cpp",
  "hpp",
  "cs",
  "php",
  "sh",
  "bash",
  "zsh",
  "fish",
  "sql",
  "css",
  "scss",
  "sass",
  "less",
  "html",
  "htm",
  "vue",
  "svelte",
  "astro",
  "json",
  "jsonc",
  "yaml",
  "yml",
  "toml",
  "xml",
  "graphql",
  "gql",
  "prisma",
  "proto",
  "lua",
  "dart",
  "ex",
  "exs",
  "erl",
  "hs",
  "scala",
  "clj",
  "zig",
  "nix",
  "gradle",
  "m",
  "mm",
  "r",
  "pl",
]);

/** Extension-free basenames that are still code to a reader. */
const CODE_BASENAMES = new Set([
  "dockerfile",
  "makefile",
  "justfile",
  "rakefile",
  "gemfile",
  "procfile",
  "brewfile",
]);

export function hubArtifactBasename(pathOrLabel: string): string {
  const trimmed = pathOrLabel.replace(/[/\\]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index === -1 ? trimmed : trimmed.slice(index + 1);
}

export function hubFileGroupId(pathOrLabel: string): HubFileGroupId {
  const name = hubArtifactBasename(pathOrLabel).toLowerCase();
  if (CODE_BASENAMES.has(name)) return "code";
  const dot = name.lastIndexOf(".");
  // A leading dot is a dotfile (`.env`), not an extension.
  if (dot <= 0) return "other";
  const extension = name.slice(dot + 1);
  if (IMAGE_EXTENSIONS.has(extension)) return "images";
  if (DOCUMENT_EXTENSIONS.has(extension)) return "documents";
  if (CODE_EXTENSIONS.has(extension)) return "code";
  return "other";
}

/** Roots a display path can be shortened against, most specific first. */
export interface HubPathRoots {
  readonly worktreePath?: string | null | undefined;
  readonly projectRoot?: string | null | undefined;
  /** Usually derived from the roots; pass one to override the guess. */
  readonly homeDir?: string | null | undefined;
}

const HOME_DIR_PATTERN =
  /^(\/Users\/[^/]+|\/home\/[^/]+|\/root|[A-Za-z]:[\\/]Users[\\/][^\\/]+)(?=[\\/]|$)/u;

/** The user's home directory as implied by a known absolute root. */
export function hubHomeDirFromRoot(root: string | null | undefined): string | null {
  if (!root) return null;
  return HOME_DIR_PATTERN.exec(root)?.[0] ?? null;
}

const stripTrailingSeparator = (value: string) => value.replace(/[/\\]+$/u, "");

function relativeTo(path: string, root: string | null | undefined): string | null {
  const base = stripTrailingSeparator(root ?? "");
  if (base.length === 0 || !path.startsWith(base)) return null;
  const rest = path.slice(base.length);
  if (rest.length === 0) return ".";
  if (rest[0] !== "/" && rest[0] !== "\\") return null;
  return rest.slice(1);
}

/**
 * What a path should read as in the panel. An absolute path inside the
 * thread's checkout is the common case and only its workspace-relative tail
 * carries information; `/tmp` and anything else outside stays absolute so it
 * is obvious it is not in the repo. The full path stays in the tooltip and
 * in copy-path, so nothing is lost.
 */
export function hubDisplayPath(path: string, roots: HubPathRoots = {}): string {
  const trimmed = path.trim();
  if (trimmed.length === 0) return path;
  const absolute = trimmed.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(trimmed);
  if (!absolute) return trimmed;
  const inWorkspace =
    relativeTo(trimmed, roots.worktreePath) ?? relativeTo(trimmed, roots.projectRoot);
  if (inWorkspace !== null) return inWorkspace;
  const home =
    roots.homeDir ??
    hubHomeDirFromRoot(roots.worktreePath) ??
    hubHomeDirFromRoot(roots.projectRoot) ??
    hubHomeDirFromRoot(trimmed);
  const inHome = relativeTo(trimmed, home);
  return inHome === null ? trimmed : `~/${inHome}`;
}

export function hubArtifactHostname(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * Pinned first, then most recently seen, then label. Stable across renders so
 * a live update never reshuffles rows the user is pointing at.
 */
export function compareHubArtifacts(left: ThreadArtifact, right: ThreadArtifact): number {
  if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
  if (left.lastSeenAt !== right.lastSeenAt) return left.lastSeenAt < right.lastSeenAt ? 1 : -1;
  return left.label.localeCompare(right.label);
}

const sorted = (artifacts: readonly ThreadArtifact[]): readonly ThreadArtifact[] =>
  [...artifacts].sort(compareHubArtifacts);

function groupFiles(artifacts: readonly ThreadArtifact[]): readonly HubFileGroup[] {
  const byGroup = new Map<HubFileGroupId, ThreadArtifact[]>();
  for (const artifact of artifacts) {
    const id = hubFileGroupId(artifact.path ?? artifact.label);
    const bucket = byGroup.get(id);
    if (bucket) bucket.push(artifact);
    else byGroup.set(id, [artifact]);
  }
  return FILE_GROUP_ORDER.flatMap((id) => {
    const bucket = byGroup.get(id);
    if (!bucket || bucket.length === 0) return [];
    return [{ id, label: FILE_GROUP_LABELS[id], artifacts: sorted(bucket) }];
  });
}

function groupMcpTools(artifacts: readonly ThreadArtifact[]): readonly HubMcpServerGroup[] {
  const byServer = new Map<string, ThreadArtifact[]>();
  for (const artifact of artifacts) {
    const server = artifact.server ?? "Unknown server";
    const bucket = byServer.get(server);
    if (bucket) bucket.push(artifact);
    else byServer.set(server, [artifact]);
  }
  return [...byServer.entries()]
    .map(([server, bucket]) => ({
      server,
      count: bucket.reduce((total, artifact) => total + artifact.count, 0),
      pinned: bucket.some((artifact) => artifact.pinned),
      // Chips read best most-used-first, with pins held at the front.
      tools: [...bucket]
        .sort((left, right) => {
          if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
          if (left.count !== right.count) return right.count - left.count;
          return left.label.localeCompare(right.label);
        })
        .map((artifact) => ({
          tool: artifact.detail ?? artifact.label,
          count: artifact.count,
          artifact,
        })),
    }))
    .sort((left, right) => {
      if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
      if (left.count !== right.count) return right.count - left.count;
      return left.server.localeCompare(right.server);
    });
}

export function filterHubArtifactsByTurn(
  artifacts: readonly ThreadArtifact[],
  turnFilter: HubTurnFilter,
  latestTurnId: TurnId | null,
): readonly ThreadArtifact[] {
  if (turnFilter === "all" || latestTurnId === null) return artifacts;
  return artifacts.filter((artifact) => artifact.last.turnId === latestTurnId);
}

export function buildHubModel(
  artifacts: readonly ThreadArtifact[],
  options: { turnFilter: HubTurnFilter; latestTurnId: TurnId | null },
): HubModel {
  const hubArtifacts = artifacts.filter(
    (artifact) =>
      artifact.kind !== "file-output" || hubFileGroupId(artifact.path ?? artifact.label) !== "code",
  );
  const visible = filterHubArtifactsByTurn(hubArtifacts, options.turnFilter, options.latestTurnId);
  const byKind = new Map<ThreadArtifact["kind"], ThreadArtifact[]>();
  for (const artifact of visible) {
    const bucket = byKind.get(artifact.kind);
    if (bucket) bucket.push(artifact);
    else byKind.set(artifact.kind, [artifact]);
  }
  const of = (kind: ThreadArtifact["kind"]) => byKind.get(kind) ?? [];

  const files = groupFiles(of("file-output"));
  const pullRequests = sorted(of("pull-request"));
  const previews = sorted(of("preview"));
  const attachments = sorted(of("attachment"));
  const outputsTotal =
    of("file-output").length + pullRequests.length + previews.length + attachments.length;

  const links = sorted(of("url-fetch"));
  const searches = sorted(of("web-search"));
  const mcpServers = groupMcpTools(of("mcp-tool"));
  const skills = sorted(of("skill"));
  const fileReads = sorted(of("file-read"));
  const subagents = sorted(of("subagent"));
  // Subagents are kept for the markdown export but have their own Hub
  // section, so they do not count toward Sources.
  const sourcesTotal =
    links.length + searches.length + of("mcp-tool").length + skills.length + fileReads.length;

  return {
    outputs: { files, pullRequests, previews, attachments, total: outputsTotal },
    sources: { links, searches, mcpServers, skills, fileReads, subagents, total: sourcesTotal },
    total: outputsTotal + sourcesTotal,
    totalAllTurns: hubArtifacts.length,
  };
}

const countSuffix = (count: number) => (count > 1 ? ` (×${count})` : "");

function markdownLink(label: string, url: string | undefined): string {
  return url ? `[${label}](${url})` : label;
}

/**
 * A pasteable brief of what a thread produced and consulted. Sections with no
 * rows are omitted so the output stays readable for a short thread.
 */
export function hubArtifactsMarkdown(
  model: HubModel,
  options: { threadTitle?: string | undefined; turnFilter?: HubTurnFilter } = {},
): string {
  const lines: string[] = [];
  const title = options.threadTitle?.trim();
  lines.push(`# ${title && title.length > 0 ? title : "Thread"} — outputs & sources`);
  if (options.turnFilter === "current") lines.push("", "_Latest turn only._");

  const { outputs, sources } = model;
  if (outputs.total > 0) {
    lines.push("", "## Outputs");
    for (const group of outputs.files) {
      lines.push("", `### ${group.label}`);
      for (const artifact of group.artifacts) {
        lines.push(`- \`${artifact.path ?? artifact.label}\`${countSuffix(artifact.count)}`);
      }
    }
    if (outputs.pullRequests.length > 0) {
      lines.push("", "### Pull requests");
      for (const artifact of outputs.pullRequests) {
        lines.push(`- ${markdownLink(artifact.label, artifact.url)}`);
      }
    }
    if (outputs.previews.length > 0) {
      lines.push("", "### Previews");
      for (const artifact of outputs.previews) {
        lines.push(`- ${markdownLink(artifact.label, artifact.url)}`);
      }
    }
    if (outputs.attachments.length > 0) {
      lines.push("", "### Attachments");
      for (const artifact of outputs.attachments) {
        lines.push(`- ${artifact.label}`);
      }
    }
  }

  if (sources.total > 0) {
    lines.push("", "## Sources");
    if (sources.links.length > 0) {
      lines.push("", "### Links");
      for (const artifact of sources.links) {
        lines.push(`- ${markdownLink(artifact.label, artifact.url)}${countSuffix(artifact.count)}`);
      }
    }
    if (sources.searches.length > 0) {
      lines.push("", "### Searches");
      for (const artifact of sources.searches) {
        lines.push(`- ${artifact.detail ?? artifact.label}${countSuffix(artifact.count)}`);
      }
    }
    if (sources.mcpServers.length > 0) {
      lines.push("", "### MCP tools");
      for (const group of sources.mcpServers) {
        const tools = group.tools
          .map((entry) => `${entry.tool}${countSuffix(entry.count)}`)
          .join(", ");
        lines.push(`- **${group.server}**: ${tools}`);
      }
    }
    if (sources.skills.length > 0) {
      lines.push("", "### Skills");
      for (const artifact of sources.skills) {
        lines.push(`- ${artifact.detail ?? artifact.label}${countSuffix(artifact.count)}`);
      }
    }
    if (sources.subagents.length > 0) {
      lines.push("", "### Subagents");
      for (const artifact of sources.subagents) {
        lines.push(`- ${artifact.label}`);
      }
    }
    if (sources.fileReads.length > 0) {
      lines.push("", `### Files read (${sources.fileReads.length})`);
      for (const artifact of sources.fileReads) {
        lines.push(`- \`${artifact.path ?? artifact.label}\`${countSuffix(artifact.count)}`);
      }
    }
  }

  if (model.total === 0) lines.push("", "_No outputs or sources yet._");
  return `${lines.join("\n")}\n`;
}
