/**
 * Hub right-panel surface: visibility into what the open thread is doing and
 * has done. Agents it spawned, its task list, what it produced (outputs) and
 * what it consulted (sources), and the MCP connectors its harness can reach.
 *
 * Everything here is derived on the client from orchestration v2 state the
 * chat view already holds: the thread shell, its projection (subagents, plans,
 * runs) and its loaded turn items. There is no server-side artifact index in
 * v2, so outputs and sources only cover the history the client has loaded;
 * "Load earlier" in the transcript extends them.
 */
import type { OrchestrationV2ThreadShell, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import {
  BookOpenIcon,
  BoxesIcon,
  CodeIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileDiffIcon,
  FileTextIcon,
  FolderOutputIcon,
  GitCommitHorizontalIcon,
  GlobeIcon,
  LinkIcon,
  MonitorPlayIcon,
  MoreHorizontalIcon,
  PaperclipIcon,
  SearchIcon,
  SparklesIcon,
  WrenchIcon,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import {
  buildHubModel,
  deriveHubArtifacts,
  hubArtifactBasename,
  hubArtifactHostname,
  hubArtifactsMarkdown,
  hubDisplayPath,
  hubWorkspaceRelativePath,
  type HubArtifact,
  type HubPathRoots,
  type HubTurnFilter,
} from "~/lib/hubArtifacts";
import { faviconUrlForOrigin } from "~/lib/favicon";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  useProjects,
  useServerConfigs,
  useThreadProjection,
  useThreadShell,
  useThreadShells,
  useThreadVisibleTurnItems,
} from "~/state/entities";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { ScrollArea } from "~/components/ui/scroll-area";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { FaviconImage } from "~/components/preview/PreviewFaviconIcon";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";

import { HubAgents } from "./HubAgents";
import { deriveHubAgents, type HubChildThread } from "./hubAgents.logic";
import { HubConnectors } from "./HubConnectors";
import { hubHarnessForDriver } from "./hubConnectors.logic";
import {
  HubDisclosure,
  HubGroupLabel,
  HubIconAction,
  HubIconTile,
  HubRow,
  HubSection,
} from "./HubPrimitives";
import { HubTasks } from "./HubTasks";
import { jumpToTranscriptRow } from "./transcriptJump";

export interface HubPanelProps {
  threadRef: ScopedThreadRef;
  /** Opens a workspace path in the file surface. */
  onOpenFile: (relativePath: string) => void;
  /** Opens the Diff surface, where code edits are read; absent outside Git. */
  onOpenDiff?: (() => void) | undefined;
  /** Roots long absolute paths are displayed relative to. */
  pathRoots: HubPathRoots;
}

/**
 * Read lists are the only list that can run long. Capping keeps the DOM small
 * without dragging a virtualizer into a side panel; the markdown export is the
 * way out for the full set.
 */
const MAX_FILE_READ_ROWS = 200;
/** Code edits fold behind one disclosure above this many: Diff is where they are read. */
const CODE_ROWS_BEFORE_COLLAPSE = 4;

const EMPTY_ITEMS: never[] = [];

function notify(title: string, type: "success" | "error" = "success") {
  toastManager.add(stackedThreadToast({ type, title }));
}

async function copyText(value: string, what: string) {
  try {
    if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
    await navigator.clipboard.writeText(value);
    notify(`Copied ${what}`);
  } catch {
    notify(`Failed to copy ${what}`, "error");
  }
}

function LinkFavicon({ url }: { url: string | undefined }) {
  return (
    <FaviconImage
      className="size-3.5 shrink-0 rounded-sm object-contain"
      fallback={<GlobeIcon className="size-3.5 shrink-0" />}
      sources={[faviconUrlForOrigin(url ?? null, 32)]}
    />
  );
}

/**
 * Containing folder of a display path ("src" for "apps/web/src/a.ts"), or null
 * for a bare name. The row label is the basename and the tooltip has the full
 * path, so the secondary column only needs enough to tell two README.md apart.
 */
function hubParentFolder(display: string): string | null {
  const segments = display.split("/").filter((segment) => segment.length > 0);
  return segments.length < 2 ? null : (segments.at(-2) ?? null);
}

function HubFileRow({
  artifact,
  icon,
  pathRoots,
  onOpenFile,
  onJump,
}: {
  artifact: HubArtifact;
  icon?: React.ReactNode;
  pathRoots: HubPathRoots;
  onOpenFile: (relativePath: string) => void;
  onJump: () => void;
}) {
  const path = artifact.path;
  const display = path === undefined ? null : hubDisplayPath(path, pathRoots);
  const openable = path === undefined ? null : hubWorkspaceRelativePath(path, pathRoots);
  return (
    <HubRow
      actions={
        <HubIconAction
          label="Copy path"
          onClick={() => void copyText(path ?? artifact.label, "path")}
        >
          <CopyIcon className="size-3.5" />
        </HubIconAction>
      }
      count={artifact.count}
      detail={display === null ? null : hubParentFolder(display)}
      icon={icon ?? <FileTextIcon />}
      label={hubArtifactBasename(path ?? artifact.label)}
      onActivate={openable ? () => onOpenFile(openable) : undefined}
      onJump={onJump}
      title={display ?? artifact.label}
    />
  );
}

function childThreadOf(
  shell: ReturnType<typeof useThreadShells>[number],
): HubChildThread & { readonly source: OrchestrationV2ThreadShell } {
  return {
    id: shell.id,
    title: shell.title,
    providerInstanceId: shell.providerInstanceId,
    modelSelection: shell.modelSelection,
    lineage: shell.lineage,
    creationSource: shell.source.creationSource,
    createdAt: shell.createdAt,
    updatedAt: shell.updatedAt,
    archivedAt: shell.archivedAt,
    latestRun: shell.latestRun,
    source: shell.source,
  };
}

export function HubPanel({ threadRef, onOpenFile, onOpenDiff, pathRoots }: HubPanelProps) {
  const [turnFilter, setTurnFilter] = useState<HubTurnFilter>("all");
  const [fileReadsOpen, setFileReadsOpen] = useState(false);
  const [codeOpen, setCodeOpen] = useState(false);
  const openLink = useOpenLink(threadRef);
  const openHubByDefault = useRightPanelStore((state) => state.openHubByDefault);

  const shell = useThreadShell(threadRef);
  const projection = useThreadProjection(threadRef)?.projection ?? null;
  const visibleItems = useThreadVisibleTurnItems(threadRef);
  const allShells = useThreadShells();
  const providers = useServerConfigs().get(threadRef.environmentId)?.providers ?? EMPTY_ITEMS;
  const allProjects = useProjects();
  const projects = useMemo(
    () => allProjects.filter((project) => project.environmentId === threadRef.environmentId),
    [allProjects, threadRef.environmentId],
  );

  // The thread's own items: a fork's inherited history belongs to its parent.
  const items = useMemo(
    () =>
      visibleItems.length === 0
        ? EMPTY_ITEMS
        : visibleItems.filter((row) => row.visibility !== "inherited").map((row) => row.item),
    [visibleItems],
  );
  const latestRunId = shell?.latestRun?.runId ?? null;
  const pullRequests = shell?.pullRequests;

  const artifacts = useMemo(
    () => deriveHubArtifacts({ items, pullRequests: pullRequests ?? [] }),
    [items, pullRequests],
  );
  const model = useMemo(
    () => buildHubModel(artifacts, { turnFilter, latestRunId }),
    [artifacts, latestRunId, turnFilter],
  );

  const environmentShells = useMemo(
    () =>
      allShells
        .filter((candidate) => candidate.environmentId === threadRef.environmentId)
        .map(childThreadOf),
    [allShells, threadRef.environmentId],
  );
  const threadsById = useMemo(
    () => new Map(environmentShells.map((thread) => [thread.id, thread.source] as const)),
    [environmentShells],
  );
  const agents = useMemo(
    () =>
      deriveHubAgents({
        threadId: threadRef.threadId,
        subagents: projection?.subagents ?? [],
        childThreads: environmentShells,
      }),
    [environmentShells, projection?.subagents, threadRef.threadId],
  );
  const parent = useMemo(() => {
    const lineage = shell?.lineage;
    if (!lineage?.parentThreadId || lineage.relationshipToParent !== "subagent") return null;
    const parentThreadId: ThreadId = lineage.parentThreadId;
    return {
      id: parentThreadId,
      title: threadsById.get(parentThreadId)?.title ?? "parent thread",
    };
  }, [shell?.lineage, threadsById]);

  const runUserMessageIds = useMemo(
    () => new Map((projection?.runs ?? []).map((run) => [run.id, run.userMessageId] as const)),
    [projection?.runs],
  );
  const harness = useMemo(() => {
    const instanceId = shell?.providerInstanceId ?? projection?.thread.providerInstanceId;
    const provider = providers.find((entry) => entry.instanceId === instanceId);
    return hubHarnessForDriver(provider?.driver ?? instanceId);
  }, [projection?.thread.providerInstanceId, providers, shell?.providerInstanceId]);

  const openUrl = useCallback(
    (url: string | undefined) => {
      if (!url) return;
      void openLink(url).catch(() => notify("Failed to open link", "error"));
    },
    [openLink],
  );

  const jumpAction = useCallback(
    (artifact: HubArtifact) => () => {
      const fallback = artifact.lastRunId ? runUserMessageIds.get(artifact.lastRunId) : undefined;
      if (!jumpToTranscriptRow(artifact.lastItemId, [fallback])) {
        notify(
          artifact.lastItemId
            ? "That step is not on screen. Scroll the chat to it and try again."
            : "This came from the thread's links, not a chat step.",
          "error",
        );
      }
    },
    [runUserMessageIds],
  );

  const copyMarkdown = useCallback(() => {
    void copyText(
      hubArtifactsMarkdown(model, {
        threadTitle: shell?.title,
        turnFilter,
        agents: agents.map((agent) => ({ title: agent.title, status: agent.status })),
      }),
      "Hub as markdown",
    );
  }, [agents, model, shell?.title, turnFilter]);

  const { outputs, sources } = model;
  const empty = model.total === 0;
  const historyImported = projection?.thread.historyOrigin === "v1_import";
  // Group labels only earn their row when a card holds more than one kind.
  const outputGroups =
    outputs.files.length +
    [
      outputs.codeFiles,
      outputs.pullRequests,
      outputs.commits,
      outputs.links,
      outputs.previews,
      outputs.attachments,
    ].filter((it) => it.length > 0).length;
  const sourceGroups = [
    sources.links,
    sources.searches,
    sources.mcpServers,
    sources.skills,
    sources.fileReads,
  ].filter((it) => it.length > 0).length;
  const outputLabel = (label: string) =>
    outputGroups > 1 ? <HubGroupLabel>{label}</HubGroupLabel> : null;
  const sourceLabel = (label: string) =>
    sourceGroups > 1 ? <HubGroupLabel>{label}</HubGroupLabel> : null;
  const collapseCode = outputs.codeFiles.length > CODE_ROWS_BEFORE_COLLAPSE;

  return (
    <div className="flex h-full min-h-0 flex-col" data-hub-panel>
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border/60 px-3">
        <ToggleGroup
          aria-label="Turn filter"
          className="shrink-0"
          onValueChange={(value) => {
            const next = value[0];
            if (next === "all" || next === "current") setTurnFilter(next);
          }}
          value={[turnFilter]}
          variant="segmented"
        >
          <Toggle aria-label="All turns" value="all">
            <span className="px-1 text-2xs">All turns</span>
          </Toggle>
          <Toggle aria-label="This turn" disabled={latestRunId === null} value="current">
            <span className="px-1 text-2xs">This turn</span>
          </Toggle>
        </ToggleGroup>
        <span className="flex-1" />
        <Menu>
          <MenuTrigger
            render={
              <Button aria-label="Hub actions" size="icon-xs" variant="ghost-muted">
                <MoreHorizontalIcon className="size-4" />
              </Button>
            }
          />
          <MenuPopup align="end">
            <MenuItem onClick={copyMarkdown}>
              <CopyIcon />
              Copy as markdown
            </MenuItem>
            <MenuSeparator />
            <MenuCheckboxItem
              checked={openHubByDefault}
              onCheckedChange={(checked) =>
                useRightPanelStore.getState().setOpenHubByDefault(checked)
              }
              variant="switch"
            >
              Open Hub on new threads
            </MenuCheckboxItem>
          </MenuPopup>
        </Menu>
      </header>

      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-3 p-3 pb-6">
          <HubAgents
            agents={agents}
            environmentId={threadRef.environmentId}
            parent={parent}
            projects={projects}
            providers={providers}
            thread={shell?.source}
            threadsById={threadsById}
          />
          <HubTasks latestRunId={latestRunId} plans={projection?.plans ?? EMPTY_ITEMS} />

          {empty ? (
            <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border/80 px-6 py-8 text-center">
              <HubIconTile size="section" tone="primary">
                <BoxesIcon />
              </HubIconTile>
              <div className="flex flex-col gap-1">
                <p className="text-sm font-medium text-foreground">
                  {turnFilter === "current" && model.totalAllTurns > 0
                    ? "Nothing from this turn yet"
                    : "Nothing here yet"}
                </p>
                <p className="max-w-64 text-xs leading-relaxed text-muted-foreground">
                  {turnFilter === "current" && model.totalAllTurns > 0
                    ? "Switch to All turns to see everything this thread has produced."
                    : historyImported
                      ? "This thread was imported from an older P3 build, which kept only its messages. New work here collects as it happens."
                      : "Files the agent writes, pull requests, commits, previews, and the pages and tools it consults collect here."}
                </p>
              </div>
            </div>
          ) : null}

          {outputs.total > 0 ? (
            <HubSection
              title="Outputs"
              icon={<FolderOutputIcon />}
              description="What this thread made: files it wrote, pull requests, commits, links, previews, attachments."
              count={outputs.total}
            >
              {outputs.pullRequests.length > 0 ? (
                <div className="flex flex-col gap-0.5">
                  {outputLabel("Pull requests")}
                  {outputs.pullRequests.map((artifact) => (
                    <HubRow
                      key={artifact.key}
                      detail={artifact.detail ?? null}
                      icon={<PullRequestGlyph.pullRequest />}
                      label={artifact.label}
                      onActivate={() => openUrl(artifact.url)}
                      onJump={artifact.lastItemId ? jumpAction(artifact) : undefined}
                      title={artifact.detail ? `${artifact.label}: ${artifact.detail}` : undefined}
                    />
                  ))}
                </div>
              ) : null}
              {outputs.commits.length > 0 ? (
                <div className="flex flex-col gap-0.5">
                  {outputLabel("Commits")}
                  {outputs.commits.map((artifact) => (
                    <HubRow
                      key={artifact.key}
                      actions={
                        <HubIconAction
                          label="Copy commit hash"
                          onClick={() => void copyText(artifact.key, "commit hash")}
                        >
                          <CopyIcon className="size-3.5" />
                        </HubIconAction>
                      }
                      detail={artifact.detail ?? null}
                      icon={<GitCommitHorizontalIcon />}
                      label={artifact.label}
                      onJump={jumpAction(artifact)}
                    />
                  ))}
                </div>
              ) : null}
              {outputs.files.map((group) => (
                <div key={group.id} className="flex flex-col gap-0.5">
                  {outputLabel(group.label)}
                  {group.artifacts.map((artifact) => (
                    <HubFileRow
                      key={artifact.key}
                      artifact={artifact}
                      onJump={jumpAction(artifact)}
                      onOpenFile={onOpenFile}
                      pathRoots={pathRoots}
                    />
                  ))}
                </div>
              ))}
              {outputs.codeFiles.length > 0 ? (
                <div className="flex flex-col gap-0.5">
                  <div className="flex items-center">
                    <span className="min-w-0 flex-1">
                      {collapseCode ? (
                        <HubDisclosure onToggle={() => setCodeOpen((it) => !it)} open={codeOpen}>
                          {outputs.codeFiles.length} code files edited
                        </HubDisclosure>
                      ) : (
                        outputLabel("Code")
                      )}
                    </span>
                    {onOpenDiff ? (
                      <Button
                        className="shrink-0"
                        onClick={onOpenDiff}
                        size="micro"
                        variant="ghost-muted"
                      >
                        <FileDiffIcon />
                        Diff
                      </Button>
                    ) : null}
                  </div>
                  {!collapseCode || codeOpen
                    ? outputs.codeFiles.map((artifact) => (
                        <HubFileRow
                          key={artifact.key}
                          artifact={artifact}
                          icon={<CodeIcon />}
                          onJump={jumpAction(artifact)}
                          onOpenFile={onOpenFile}
                          pathRoots={pathRoots}
                        />
                      ))
                    : null}
                </div>
              ) : null}
              {outputs.links.length > 0 ? (
                <div className="flex flex-col gap-0.5">
                  {outputLabel("Links")}
                  {outputs.links.map((artifact) => {
                    const host = hubArtifactHostname(artifact.url);
                    return (
                      <HubRow
                        key={artifact.key}
                        count={artifact.count}
                        detail={host && !artifact.label.includes(host) ? host : null}
                        icon={<LinkIcon />}
                        label={artifact.label}
                        onActivate={() => openUrl(artifact.url)}
                        onJump={jumpAction(artifact)}
                        title={artifact.url ?? artifact.label}
                      />
                    );
                  })}
                </div>
              ) : null}
              {outputs.previews.length > 0 ? (
                <div className="flex flex-col gap-0.5">
                  {outputLabel("Previews")}
                  {outputs.previews.map((artifact) => {
                    const host = hubArtifactHostname(artifact.url);
                    return (
                      <HubRow
                        key={artifact.key}
                        detail={host && !artifact.label.includes(host) ? host : null}
                        icon={<MonitorPlayIcon />}
                        label={artifact.label}
                        onActivate={artifact.url ? () => openUrl(artifact.url) : undefined}
                        onJump={jumpAction(artifact)}
                        title={artifact.url ?? artifact.label}
                      />
                    );
                  })}
                </div>
              ) : null}
              {outputs.attachments.length > 0 ? (
                <div className="flex flex-col gap-0.5">
                  {outputLabel("Attachments")}
                  {outputs.attachments.map((artifact) => (
                    <HubRow
                      key={artifact.key}
                      icon={<PaperclipIcon />}
                      label={artifact.label}
                      onJump={jumpAction(artifact)}
                    />
                  ))}
                </div>
              ) : null}
            </HubSection>
          ) : null}

          {sources.total > 0 ? (
            <HubSection
              title="Sources"
              icon={<BookOpenIcon />}
              description="What the agent looked at to get there: pages, searches, MCP tools, skills, files it read."
              count={sources.total}
            >
              {sources.links.length > 0 ? (
                <div className="flex flex-col gap-0.5">
                  {sourceLabel("Pages")}
                  {sources.links.map((artifact) => {
                    const host = hubArtifactHostname(artifact.url);
                    return (
                      <HubRow
                        key={artifact.key}
                        actions={
                          <HubIconAction
                            label="Open externally"
                            onClick={() => openUrl(artifact.url)}
                          >
                            <ExternalLinkIcon className="size-3.5" />
                          </HubIconAction>
                        }
                        count={artifact.count}
                        detail={host && !artifact.label.includes(host) ? host : null}
                        icon={<LinkFavicon url={artifact.url} />}
                        label={artifact.label}
                        onActivate={() => openUrl(artifact.url)}
                        onJump={jumpAction(artifact)}
                        title={artifact.url ?? artifact.label}
                      />
                    );
                  })}
                </div>
              ) : null}
              {sources.searches.length > 0 ? (
                <div className="flex flex-col gap-0.5">
                  {sourceLabel("Searches")}
                  {sources.searches.map((artifact) => (
                    <HubRow
                      key={artifact.key}
                      count={artifact.count}
                      icon={<SearchIcon />}
                      label={artifact.detail ?? artifact.label}
                      onJump={jumpAction(artifact)}
                    />
                  ))}
                </div>
              ) : null}
              {sources.mcpServers.length > 0 ? (
                <div className="flex flex-col gap-0.5">
                  {sourceLabel("MCP tools")}
                  {sources.mcpServers.map((group) => (
                    <div key={group.server} className="flex gap-2.5 px-1 py-1.5">
                      <HubIconTile>
                        <WrenchIcon />
                      </HubIconTile>
                      <div className="flex min-w-0 flex-1 flex-col gap-1.5 pt-0.5">
                        <div className="flex items-center gap-2">
                          <span className="min-w-0 flex-1 truncate text-xs text-foreground">
                            {group.server}
                          </span>
                          {group.count > 1 ? (
                            <span className="text-3xs tabular-nums text-muted-foreground/60">
                              ×{group.count}
                            </span>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {group.tools.map((entry) => (
                            <Tooltip key={entry.artifact.key}>
                              <TooltipTrigger
                                render={
                                  <button
                                    className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-3xs text-muted-foreground hover:bg-primary/12 hover:text-primary"
                                    onClick={jumpAction(entry.artifact)}
                                    type="button"
                                  >
                                    {entry.tool}
                                    {entry.count > 1 ? (
                                      <span className="ml-1 tabular-nums opacity-70">
                                        ×{entry.count}
                                      </span>
                                    ) : null}
                                  </button>
                                }
                              />
                              <TooltipPopup side="top">
                                {group.server} · {entry.tool}: jump to where it ran
                              </TooltipPopup>
                            </Tooltip>
                          ))}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
              {sources.skills.length > 0 ? (
                <div className="flex flex-col gap-0.5">
                  {sourceLabel("Skills")}
                  {sources.skills.map((artifact) => (
                    <HubRow
                      key={artifact.key}
                      count={artifact.count}
                      icon={<SparklesIcon />}
                      label={artifact.detail ?? artifact.label}
                      onJump={jumpAction(artifact)}
                    />
                  ))}
                </div>
              ) : null}
              {sources.fileReads.length > 0 ? (
                <div className="flex flex-col gap-0.5">
                  <HubDisclosure
                    onToggle={() => setFileReadsOpen((it) => !it)}
                    open={fileReadsOpen}
                  >
                    {sources.fileReads.length} {sources.fileReads.length === 1 ? "file" : "files"}{" "}
                    read
                  </HubDisclosure>
                  {fileReadsOpen ? (
                    <>
                      {sources.fileReads.slice(0, MAX_FILE_READ_ROWS).map((artifact) => (
                        <HubFileRow
                          key={artifact.key}
                          artifact={artifact}
                          onJump={jumpAction(artifact)}
                          onOpenFile={onOpenFile}
                          pathRoots={pathRoots}
                        />
                      ))}
                      {sources.fileReads.length > MAX_FILE_READ_ROWS ? (
                        <p className="px-2 py-1 text-2xs text-muted-foreground/70">
                          Showing the {MAX_FILE_READ_ROWS} most recent of {sources.fileReads.length}
                          . Copy as markdown for the full list.
                        </p>
                      ) : null}
                    </>
                  ) : null}
                </div>
              ) : null}
            </HubSection>
          ) : null}

          <HubConnectors environmentId={threadRef.environmentId} harness={harness} items={items} />
        </div>
      </ScrollArea>
    </div>
  );
}
