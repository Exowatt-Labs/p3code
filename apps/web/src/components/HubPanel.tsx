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
  BoxesIcon,
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileTextIcon,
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
import { HubGroupLabel, HubIconAction, HubRow, HubSectionHeader } from "./hub/HubPrimitives";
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
      className="size-3 shrink-0 rounded-sm object-contain"
      fallback={<GlobeIcon className="size-3 shrink-0" />}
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
      className="flex items-center gap-1 px-1.5 py-1"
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
        className="h-6 flex-1 text-xs"
        onChange={(event) => setValue(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") onCancel();
        }}
        placeholder="Path or URL"
        value={value}
      />
      <Button className="h-6 px-2 text-[.7rem]" size="sm" type="submit" variant="secondary">
        Add
      </Button>
      <HubIconAction label="Cancel" onClick={onCancel}>
        <XIcon className="size-3" />
      </HubIconAction>
    </form>
  );
}

/**
 * File-shaped rows. The label is the basename and the secondary column is the
 * path shortened against the thread's checkout; the tooltip and copy-path
 * always carry the full path the agent actually touched.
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
  const display = path === undefined ? null : hubDisplayPath(path, pathRoots);
  return (
    <HubRow
      actions={
        <HubIconAction
          label="Copy path"
          onClick={() => void copyText(path ?? artifact.label, "path")}
        >
          <CopyIcon className="size-3" />
        </HubIconAction>
      }
      count={artifact.count}
      detail={display}
      detailIsPath
      icon={<FileTextIcon className="size-3" />}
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

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-8 shrink-0 items-center gap-2 border-b border-border/60 px-2">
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
            <span className="px-0.5 text-[.65rem]">All turns</span>
          </Toggle>
          <Toggle aria-label="This turn" value="current">
            <span className="px-0.5 text-[.65rem]">This turn</span>
          </Toggle>
        </ToggleGroup>
        <span className="flex-1" />
        <Menu>
          <MenuTrigger
            render={
              <Button aria-label="Hub actions" size="icon-micro" variant="ghost">
                <MoreHorizontalIcon className="size-3.5" />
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
        <div className="flex flex-col gap-2 p-2">
          <HubLiveAgents model={agentModel} onOpenAgents={onOpenAgents} />
          <HubTasks activities={activities} latestTurnId={latestTurnId} />

          {empty ? (
            <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
              <BoxesIcon aria-hidden className="size-6 text-muted-foreground/60" />
              <p className="text-sm font-medium">
                {turnFilter === "current" && model.totalAllTurns > 0
                  ? "Nothing from this turn yet"
                  : "Nothing here yet"}
              </p>
              <p className="max-w-56 text-xs text-muted-foreground">
                {turnFilter === "current" && model.totalAllTurns > 0
                  ? "Switch to All turns to see everything this thread has produced."
                  : "Files the agent writes, pull requests, previews, and the pages, tools and skills it consults collect here as the thread works."}
              </p>
            </div>
          ) : null}

          {outputs.total > 0 ? (
            <section>
              <HubSectionHeader
                title="Outputs"
                count={outputs.total}
                action={
                  actions.available ? (
                    <HubIconAction label="Add an output" onClick={() => setAddOpen((it) => !it)}>
                      <PlusIcon className="size-3" />
                    </HubIconAction>
                  ) : undefined
                }
              />
              {addOpen ? (
                <HubAddForm onCancel={() => setAddOpen(false)} onSubmit={addArtifact} />
              ) : null}
              {outputs.files.map((group) => (
                <div key={group.id}>
                  <HubGroupLabel>{group.label}</HubGroupLabel>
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
                <div>
                  <HubGroupLabel>Pull requests</HubGroupLabel>
                  {outputs.pullRequests.map((artifact) => (
                    <HubRow
                      key={artifact.key}
                      detail={artifact.detail ?? null}
                      icon={<GitPullRequestIcon className="size-3" />}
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
                <div>
                  <HubGroupLabel>Previews</HubGroupLabel>
                  {outputs.previews.map((artifact) => (
                    <HubRow
                      key={artifact.key}
                      detail={hubArtifactHostname(artifact.url)}
                      icon={<MonitorPlayIcon className="size-3" />}
                      label={artifact.label}
                      onActivate={() => openUrl(artifact.url)}
                      onJump={jumpAction(artifact)}
                      onTogglePin={pinAction(artifact)}
                      pinned={artifact.pinned}
                    />
                  ))}
                </div>
              ) : null}
              {outputs.attachments.length > 0 ? (
                <div>
                  <HubGroupLabel>Attachments</HubGroupLabel>
                  {outputs.attachments.map((artifact) => (
                    <HubRow
                      key={artifact.key}
                      icon={<PaperclipIcon className="size-3" />}
                      label={artifact.label}
                      onJump={jumpAction(artifact)}
                      onTogglePin={pinAction(artifact)}
                      pinned={artifact.pinned}
                    />
                  ))}
                </div>
              ) : null}
            </section>
          ) : null}

          {sources.total > 0 ? (
            <section>
              <HubSectionHeader title="Sources" count={sources.total} />
              {sources.links.length > 0 ? (
                <div>
                  <HubGroupLabel>Links</HubGroupLabel>
                  {sources.links.map((artifact) => (
                    <HubRow
                      key={artifact.key}
                      actions={
                        <HubIconAction
                          label="Open externally"
                          onClick={() => openUrl(artifact.url)}
                        >
                          <ExternalLinkIcon className="size-3" />
                        </HubIconAction>
                      }
                      count={artifact.count}
                      detail={hubArtifactHostname(artifact.url)}
                      icon={<LinkFavicon url={artifact.url} />}
                      label={artifact.label}
                      onActivate={() => openUrl(artifact.url)}
                      onJump={jumpAction(artifact)}
                      onTogglePin={pinAction(artifact)}
                      pinned={artifact.pinned}
                      title={artifact.url ?? artifact.label}
                    />
                  ))}
                </div>
              ) : null}
              {sources.searches.length > 0 ? (
                <div>
                  <HubGroupLabel>Searches</HubGroupLabel>
                  {sources.searches.map((artifact) => (
                    <HubRow
                      key={artifact.key}
                      count={artifact.count}
                      icon={<SearchIcon className="size-3" />}
                      label={artifact.detail ?? artifact.label}
                      onJump={jumpAction(artifact)}
                      onTogglePin={pinAction(artifact)}
                      pinned={artifact.pinned}
                    />
                  ))}
                </div>
              ) : null}
              {sources.mcpServers.length > 0 ? (
                <div>
                  <HubGroupLabel>MCP tools</HubGroupLabel>
                  {sources.mcpServers.map((group) => (
                    <div key={group.server} className="px-1.5 py-1">
                      <div className="flex items-center gap-2">
                        <WrenchIcon className="size-3 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate text-xs">{group.server}</span>
                        <span className="font-mono text-[.65rem] tabular-nums text-muted-foreground/70">
                          ×{group.count}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1 pl-5">
                        {group.tools.map((entry) => (
                          <Tooltip key={entry.artifact.key}>
                            <TooltipTrigger
                              render={
                                <button
                                  className="rounded-full border border-border/60 px-1.5 py-px font-mono text-[.6rem] text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                                  onClick={jumpAction(entry.artifact)}
                                  type="button"
                                >
                                  {entry.tool}
                                  {entry.count > 1 ? (
                                    <span className="ml-1 tabular-nums">×{entry.count}</span>
                                  ) : null}
                                </button>
                              }
                            />
                            <TooltipPopup side="top">
                              {group.server} · {entry.tool} — jump to source
                            </TooltipPopup>
                          </Tooltip>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
              {sources.skills.length > 0 ? (
                <div>
                  <HubGroupLabel>Skills</HubGroupLabel>
                  {sources.skills.map((artifact) => (
                    <HubRow
                      key={artifact.key}
                      count={artifact.count}
                      icon={<SparklesIcon className="size-3" />}
                      label={artifact.detail ?? artifact.label}
                      onJump={jumpAction(artifact)}
                      onTogglePin={pinAction(artifact)}
                      pinned={artifact.pinned}
                    />
                  ))}
                </div>
              ) : null}
              {sources.subagents.length > 0 ? (
                <div>
                  <HubGroupLabel>Subagents</HubGroupLabel>
                  {sources.subagents.map((artifact) => (
                    <HubRow
                      key={artifact.key}
                      icon={<BotIcon className="size-3" />}
                      label={artifact.label}
                      onActivate={onOpenAgents}
                      onJump={jumpAction(artifact)}
                      onTogglePin={pinAction(artifact)}
                      pinned={artifact.pinned}
                    />
                  ))}
                </div>
              ) : null}
              {sources.fileReads.length > 0 ? (
                <div>
                  <button
                    className="flex h-6 w-full items-center gap-1 px-1.5 text-[.65rem] text-muted-foreground hover:text-foreground"
                    onClick={() => setFileReadsOpen((it) => !it)}
                    type="button"
                  >
                    {fileReadsOpen ? (
                      <ChevronDownIcon className="size-3" />
                    ) : (
                      <ChevronRightIcon className="size-3" />
                    )}
                    {sources.fileReads.length} {sources.fileReads.length === 1 ? "file" : "files"}{" "}
                    read
                  </button>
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
                        <p className="px-1.5 py-1 text-[.65rem] text-muted-foreground/70">
                          Showing the {MAX_FILE_READ_ROWS} most recent of {sources.fileReads.length}
                          . Copy as markdown for the full list.
                        </p>
                      ) : null}
                    </>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}

          <HubConnectors activities={activities} environmentId={threadRef?.environmentId ?? null} />
        </div>
      </ScrollArea>
    </div>
  );
}
