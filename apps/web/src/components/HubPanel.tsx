/**
 * Hub right-panel surface: what this thread produced (outputs) and what it
 * consulted (sources), plus a glance at whatever agents are still running.
 *
 * The thread's artifact index arrives with ordinary thread snapshots, so this
 * component is a pure projection of `thread.artifacts`: grouping and the
 * markdown export live in `~/lib/hubArtifacts` and are memoized on the array
 * identity, and no row runs a timer except the live agents' elapsed clocks.
 */
import type { AgentPanelModel } from "@t3tools/client-runtime/state/subagentRuntime";
import type {
  OrchestrationThreadActivity,
  ScopedThreadRef,
  ThreadArtifact,
  TurnId,
} from "@t3tools/contracts";
import {
  BookOpenIcon,
  BoxesIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderOutputIcon,
  GitPullRequestIcon,
  GlobeIcon,
  MonitorPlayIcon,
  MoreHorizontalIcon,
  PaperclipIcon,
  PlusIcon,
  SearchIcon,
  SparklesIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import { useThreadArtifactActions } from "~/hooks/useThreadArtifactActions";
import {
  buildHubModel,
  hubArtifactBasename,
  hubArtifactHostname,
  hubArtifactsMarkdown,
  hubDisplayPath,
  type HubPathRoots,
  type HubTurnFilter,
} from "~/lib/hubArtifacts";
import { faviconUrlForOrigin } from "~/lib/favicon";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { ScrollArea } from "~/components/ui/scroll-area";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { FaviconImage } from "~/components/preview/PreviewFaviconIcon";

import { HubConnectors } from "./hub/HubConnectors";
import { HubLiveAgents } from "./hub/HubLiveAgents";
import { HubTasks } from "./hub/HubTasks";
import {
  HubDisclosure,
  HubGroupLabel,
  HubIconAction,
  HubIconTile,
  HubRow,
  HubSection,
} from "./hub/HubPrimitives";
import { jumpToTranscriptRow } from "./hub/transcriptJump";

export interface HubPanelProps {
  threadRef: ScopedThreadRef | null;
  threadTitle: string;
  artifacts: readonly ThreadArtifact[];
  latestTurnId: TurnId | null;
  agentModel: AgentPanelModel;
  /** Thread activities, for the connector section's MCP inventory snapshot. */
  activities: readonly OrchestrationThreadActivity[];
  /** Switches the right panel to the full Agents surface. */
  onOpenAgents: () => void;
  /** Opens a workspace path in the file/diff surface. */
  onOpenFile: (relativePath: string) => void;
  /** Roots long absolute paths are displayed relative to. */
  pathRoots: HubPathRoots;
}

/**
 * Read lists are the only list that can run long. Capping keeps the DOM small
 * without dragging a virtualizer into a side panel; the markdown export is the
 * way out for the full set.
 */
const MAX_FILE_READ_ROWS = 200;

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

/** Add form for a path or a URL. Kind is inferred from the shape of the value. */
function HubAddForm({
  onCancel,
  onSubmit,
}: {
  onCancel: () => void;
  onSubmit: (value: string) => void;
}) {
  const [value, setValue] = useState("");
  return (
    <form
      className="mb-1 flex items-center gap-1.5 px-1"
      onSubmit={(event) => {
        event.preventDefault();
        const trimmed = value.trim();
        if (trimmed.length === 0) return;
        onSubmit(trimmed);
        setValue("");
      }}
    >
      <Input
        autoFocus
        aria-label="Path or URL"
        className="h-7 flex-1 text-xs"
        onChange={(event) => setValue(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") onCancel();
        }}
        placeholder="Path or URL"
        value={value}
      />
      <Button size="compact" type="submit" variant="secondary">
        Add
      </Button>
      <HubIconAction label="Cancel" onClick={onCancel}>
        <XIcon className="size-3.5" />
      </HubIconAction>
    </form>
  );
}

/**
 * Containing folder of a display path ("src" for "apps/web/src/a.ts"), or null
 * for a bare name. The row label is already the basename and the tooltip has
 * the full path, so the secondary column only needs enough to tell two
 * README.md rows apart.
 */
function hubParentFolder(display: string): string | null {
  const segments = display.split("/").filter((segment) => segment.length > 0);
  return segments.length < 2 ? null : (segments.at(-2) ?? null);
}

/**
 * File-shaped rows. The label is the basename and the secondary column is its
 * folder; the tooltip and copy-path always carry the full path the agent
 * actually touched.
 */
function HubFileRow({
  artifact,
  pathRoots,
  onOpenFile,
  onJump,
  onTogglePin,
}: {
  artifact: ThreadArtifact;
  pathRoots: HubPathRoots;
  onOpenFile: (relativePath: string) => void;
  onJump: () => void;
  onTogglePin: (() => void) | undefined;
}) {
  const path = artifact.path;
  const folder = path === undefined ? null : hubParentFolder(hubDisplayPath(path, pathRoots));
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
      detail={folder}
      icon={<FileTextIcon />}
      label={hubArtifactBasename(path ?? artifact.label)}
      onActivate={path ? () => onOpenFile(path) : undefined}
      onJump={onJump}
      onTogglePin={onTogglePin}
      pinned={artifact.pinned}
      title={path ?? artifact.label}
    />
  );
}

export function HubPanel({
  threadRef,
  threadTitle,
  artifacts,
  latestTurnId,
  agentModel,
  activities,
  onOpenAgents,
  onOpenFile,
  pathRoots,
}: HubPanelProps) {
  const [turnFilter, setTurnFilter] = useState<HubTurnFilter>("all");
  const [addOpen, setAddOpen] = useState(false);
  const [fileReadsOpen, setFileReadsOpen] = useState(false);
  const openLink = useOpenLink(threadRef);
  const actions = useThreadArtifactActions(threadRef);

  const model = useMemo(
    () => buildHubModel(artifacts, { turnFilter, latestTurnId }),
    [artifacts, latestTurnId, turnFilter],
  );

  const openUrl = useCallback(
    (url: string | undefined) => {
      if (!url) return;
      void openLink(url).catch(() => notify("Failed to open link", "error"));
    },
    [openLink],
  );

  const jumpAction = useCallback(
    (artifact: ThreadArtifact) => () => {
      const rowId = artifact.last.activityId ?? artifact.last.turnId;
      if (!jumpToTranscriptRow(rowId)) notify("That step is no longer in view", "error");
    },
    [],
  );

  const pinAction = useCallback(
    (artifact: ThreadArtifact) =>
      actions.available ? () => void actions.setPinned(artifact, !artifact.pinned) : undefined,
    [actions],
  );

  const copyMarkdown = useCallback(() => {
    void copyText(hubArtifactsMarkdown(model, { threadTitle, turnFilter }), "hub markdown");
  }, [model, threadTitle, turnFilter]);

  const addArtifact = useCallback(
    (value: string) => {
      const isUrl = /^https?:\/\//i.test(value);
      void actions
        .add({
          kind: isUrl ? "url-fetch" : "file-output",
          label: isUrl ? value : hubArtifactBasename(value),
          ...(isUrl ? { url: value } : { path: value }),
        })
        .then(() => setAddOpen(false));
    },
    [actions],
  );

  const { outputs, sources } = model;
  const empty = model.total === 0;
  // Group labels only earn their row when a card holds more than one kind.
  const outputGroups =
    outputs.files.length +
    [outputs.pullRequests, outputs.previews, outputs.attachments].filter((it) => it.length > 0)
      .length;
  const sourceGroups = [sources.links, sources.searches, sources.mcpServers, sources.skills].filter(
    (it) => it.length > 0,
  ).length;
  const outputLabel = (label: string) =>
    outputGroups > 1 ? <HubGroupLabel>{label}</HubGroupLabel> : null;
  const sourceLabel = (label: string) =>
    sourceGroups > 1 ? <HubGroupLabel>{label}</HubGroupLabel> : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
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
            <span className="px-1 text-[.6875rem]">All turns</span>
          </Toggle>
          <Toggle aria-label="This turn" value="current">
            <span className="px-1 text-[.6875rem]">This turn</span>
          </Toggle>
        </ToggleGroup>
        <span className="flex-1" />
        <Menu>
          <MenuTrigger
            render={
              <Button
                aria-label="Hub actions"
                className="text-muted-foreground"
                size="icon-xs"
                variant="ghost"
              >
                <MoreHorizontalIcon className="size-4" />
              </Button>
            }
          />
          <MenuPopup align="end">
            <MenuItem onClick={copyMarkdown}>
              <CopyIcon />
              Copy as markdown
            </MenuItem>
          </MenuPopup>
        </Menu>
      </header>

      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-3 p-3 pb-6">
          <HubTasks activities={activities} latestTurnId={latestTurnId} />
          <HubLiveAgents model={agentModel} onOpenAgents={onOpenAgents} />

          {empty ? (
            <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border/80 px-6 py-8 text-center">
              <HubIconTile size="section" tone="primary">
                <BoxesIcon />
              </HubIconTile>
              <div className="flex flex-col gap-1">
                <p className="text-[.8125rem] font-medium text-foreground">
                  {turnFilter === "current" && model.totalAllTurns > 0
                    ? "Nothing from this turn yet"
                    : "Nothing here yet"}
                </p>
                <p className="max-w-60 text-xs leading-relaxed text-muted-foreground">
                  {turnFilter === "current" && model.totalAllTurns > 0
                    ? "Switch to All turns to see everything this thread has produced."
                    : "Files the agent writes, pull requests, previews, and the pages and tools it consults collect here."}
                </p>
              </div>
            </div>
          ) : null}

          {outputs.total > 0 ? (
            <HubSection
              title="Outputs"
              icon={<FolderOutputIcon />}
              description="What this thread made: files it wrote, pull requests, previews, attachments."
              count={outputs.total}
              action={
                actions.available ? (
                  <HubIconAction label="Add an output" onClick={() => setAddOpen((it) => !it)}>
                    <PlusIcon className="size-3.5" />
                  </HubIconAction>
                ) : undefined
              }
            >
              {addOpen ? (
                <HubAddForm onCancel={() => setAddOpen(false)} onSubmit={addArtifact} />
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
                      onTogglePin={pinAction(artifact)}
                      pathRoots={pathRoots}
                    />
                  ))}
                </div>
              ))}
              {outputs.pullRequests.length > 0 ? (
                <div className="flex flex-col gap-0.5">
                  {outputLabel("Pull requests")}
                  {outputs.pullRequests.map((artifact) => (
                    <HubRow
                      key={artifact.key}
                      detail={artifact.detail ?? null}
                      icon={<GitPullRequestIcon />}
                      label={artifact.label}
                      onActivate={() => openUrl(artifact.url)}
                      onJump={jumpAction(artifact)}
                      onTogglePin={pinAction(artifact)}
                      pinned={artifact.pinned}
                    />
                  ))}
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
                        onActivate={() => openUrl(artifact.url)}
                        onJump={jumpAction(artifact)}
                        onTogglePin={pinAction(artifact)}
                        pinned={artifact.pinned}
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
                      onTogglePin={pinAction(artifact)}
                      pinned={artifact.pinned}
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
                  {sourceLabel("Links")}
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
                        onTogglePin={pinAction(artifact)}
                        pinned={artifact.pinned}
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
                      onTogglePin={pinAction(artifact)}
                      pinned={artifact.pinned}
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
                            <span className="text-[.625rem] tabular-nums text-muted-foreground/60">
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
                                    className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[.625rem] text-muted-foreground hover:bg-primary/12 hover:text-primary"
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
                      onTogglePin={pinAction(artifact)}
                      pinned={artifact.pinned}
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
                          onTogglePin={pinAction(artifact)}
                          pathRoots={pathRoots}
                        />
                      ))}
                      {sources.fileReads.length > MAX_FILE_READ_ROWS ? (
                        <p className="px-2 py-1 text-[.6875rem] text-muted-foreground/70">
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

          <HubConnectors activities={activities} environmentId={threadRef?.environmentId ?? null} />
        </div>
      </ScrollArea>
    </div>
  );
}
