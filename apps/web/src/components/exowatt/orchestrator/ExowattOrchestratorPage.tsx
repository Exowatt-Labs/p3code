/**
 * Exowatt: /orchestrator, the experimental Orchestrator tab
 * (`exowatt.orchestratorTab`). Two resizable columns: the orchestrator
 * thread's chat at full height on the left, and on the right the latest
 * generated view above a grouped board of every other open thread (needs you,
 * errors, working, done, quiet). The P3 sidebar folds to an icon rail while
 * the tab is open, since the board replaces its thread list, and a board card
 * opens its thread in a drawer without leaving the tab. Everything arrives on
 * existing subscriptions (thread shells, the signal feed), so nothing polls.
 */
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ExowattThreadSignal, ScopedThreadRef } from "@t3tools/contracts";
import { Navigate, useRouter } from "@tanstack/react-router";
import {
  BotIcon,
  CheckIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  Grid2x2PlusIcon,
  PanelLeftOpenIcon,
  PinIcon,
  XIcon,
} from "lucide-react";
import {
  memo,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

import { isElectron } from "../../../env";
import {
  updateClientSettings,
  useClientSettings,
  useEnvironmentSettings,
  useUpdateEnvironmentSettings,
} from "../../../hooks/useSettings";
import { useThreadActions } from "../../../hooks/useThreadActions";
import { observeResize } from "../../../lib/observeResize";
import { cn } from "../../../lib/utils";
import { useThreadShells } from "../../../state/entities";
import { exowattThreadSignalsEnvironment } from "../../../state/exowattThreadSignals";
import { useEnvironmentQuery } from "../../../state/query";
import { useAtomCommand } from "../../../state/use-atom-command";
import { buildThreadRouteParams } from "../../../threadRoutes";
import ChatView from "../../ChatView";
import { Button } from "../../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Sheet, SheetPopup } from "../../ui/sheet";
import { SidebarInset, useSidebar } from "../../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";
import { splitLeadingEmoji, tidyEmoji } from "../genui/genUiText";
import { ExowattFontAwesomeGlyph, useExowattThreadIconName } from "../ExowattThreadIcon";
import { GenUiPanel } from "../genui/GenUiView";
import {
  buildOrchestratorBoard,
  clampSplit,
  groupOrchestratorBoard,
  type OrchestratorBoardCard,
  type OrchestratorBoardGroupId,
  orchestratorCandidates,
  orchestratorPanels,
  resolveOrchestratorThread,
} from "./exowattOrchestrator.logic";

const NO_SIGNALS: ReadonlyArray<ExowattThreadSignal> = [];

const refKey = (ref: ScopedThreadRef) => `${ref.environmentId}\u0000${ref.threadId}`;

export function ExowattOrchestratorPage() {
  const enabled = useClientSettings((settings) => settings["exowatt.orchestratorTab"]);
  if (!enabled) return <Navigate to="/agents" replace />;
  return <OrchestratorPageContent />;
}

const SPLIT_STORAGE_KEY = "p3:orchestrator:split:v1";

function readSplit(): number {
  try {
    return clampSplit(Number(window.localStorage.getItem(SPLIT_STORAGE_KEY) ?? "0.42"));
  } catch {
    return 0.42;
  }
}

/**
 * Folds the P3 sidebar while the tab is open and puts it back on the way
 * out, so the board is the only thread list on screen.
 */
function useFoldedSidebar() {
  const { open, setOpen, isMobile } = useSidebar();
  const fold = useEffectEvent(() => {
    if (isMobile || !open) return false;
    void setOpen(false);
    return true;
  });
  const unfold = useEffectEvent(() => void setOpen(true));
  useEffect(() => {
    const folded = fold();
    return () => {
      if (folded) unfold();
    };
  }, []);
}

function OrchestratorPageContent() {
  const shells = useThreadShells();
  const chosen = useClientSettings((settings) => settings["exowatt.orchestratorThread"]);
  const orchestrator = resolveOrchestratorThread(shells, chosen);
  const candidates = orchestratorCandidates(shells);
  const [split, setSplit] = useState(readSplit);
  const [drawer, setDrawer] = useState<ScopedThreadRef | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  useFoldedSidebar();

  const saveSplit = (next: number) => {
    const value = clampSplit(next);
    setSplit(value);
    try {
      window.localStorage.setItem(SPLIT_STORAGE_KEY, String(value));
    } catch {
      // Storage full or blocked: the split still applies for this session.
    }
  };
  const dragSplit = (event: ReactPointerEvent<HTMLDivElement>) => {
    const row = rowRef.current;
    if (!row) return;
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const bounds = row.getBoundingClientRect();
    const move = (moveEvent: PointerEvent) =>
      setSplit(clampSplit((moveEvent.clientX - bounds.left) / bounds.width));
    const end = (endEvent: PointerEvent) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      saveSplit((endEvent.clientX - bounds.left) / bounds.width);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
  };

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none isolate">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
        <WorkspacePageHeader electron={isElectron}>
          <WorkspaceBreadcrumb ariaLabel="Orchestrator breadcrumb" className="min-w-0">
            <WorkspaceBreadcrumbItem current>
              <h1>Orchestrator</h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          <div className="ml-auto flex items-center gap-2 [-webkit-app-region:no-drag]">
            <Select
              value={
                orchestrator
                  ? refKey(scopeThreadRef(orchestrator.environmentId, orchestrator.id))
                  : ""
              }
              onValueChange={(value) => {
                const next = candidates.find(
                  (thread) => refKey(scopeThreadRef(thread.environmentId, thread.id)) === value,
                );
                if (next) {
                  void updateClientSettings({
                    "exowatt.orchestratorThread": scopeThreadRef(next.environmentId, next.id),
                  });
                }
              }}
            >
              <SelectTrigger aria-label="Orchestrator thread" size="xs" className="w-56">
                <SelectValue>{orchestrator?.title ?? "Pick an orchestrator thread"}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {candidates.map((thread) => (
                  <SelectItem
                    key={refKey(scopeThreadRef(thread.environmentId, thread.id))}
                    value={refKey(scopeThreadRef(thread.environmentId, thread.id))}
                  >
                    {thread.pinnedAt !== null ? "📌 " : ""}
                    {thread.title}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </WorkspacePageHeader>

        <div ref={rowRef} className="flex min-h-0 min-w-0 flex-1 border-t border-border">
          <OrchestratorRail />
          {orchestrator ? (
            <>
              <div
                className="relative flex min-h-0 min-w-0 flex-col [&_.chat-markdown]:text-base [&_.chat-markdown]:leading-normal"
                style={{ width: `${split * 100}%` }}
                data-orchestrator-chat=""
              >
                <ChatView
                  key={scopedThreadKey(scopeThreadRef(orchestrator.environmentId, orchestrator.id))}
                  environmentId={orchestrator.environmentId}
                  threadId={orchestrator.id}
                  routeKind="server"
                  reserveTitleBarControlInset={false}
                  exowattEmbedded
                />
              </div>
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize chat and board"
                aria-valuemin={30}
                aria-valuemax={70}
                aria-valuenow={Math.round(split * 100)}
                tabIndex={0}
                onPointerDown={dragSplit}
                onDoubleClick={() => saveSplit(0.42)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowLeft") saveSplit(split - 0.02);
                  if (event.key === "ArrowRight") saveSplit(split + 0.02);
                }}
                className="w-1.5 shrink-0 cursor-col-resize touch-none border-x border-border bg-muted/40 outline-none hover:bg-accent focus-visible:bg-accent"
              />
              <OrchestratorBoard shells={shells} orchestrator={orchestrator} onOpen={setDrawer} />
            </>
          ) : (
            <p className="p-6 text-sm text-muted-foreground">
              Pin your orchestrator thread, or pick one above.
            </p>
          )}
        </div>
      </div>
      <ThreadDrawer threadRef={drawer} onClose={() => setDrawer(null)} />
    </SidebarInset>
  );
}

/** The folded P3 sidebar: expand it, or jump to the other P3 pages. */
function OrchestratorRail() {
  const router = useRouter();
  const { open, setOpen, isMobile } = useSidebar();
  if (isMobile || open) return null;
  const entries = [
    { label: "Show sidebar", icon: PanelLeftOpenIcon, run: () => void setOpen(true) },
    { label: "Agents", icon: BotIcon, run: () => void router.navigate({ to: "/agents" }) },
    {
      label: "Customize",
      icon: Grid2x2PlusIcon,
      run: () => void router.navigate({ to: "/customize" }),
    },
  ];
  return (
    <nav
      aria-label="P3 navigation"
      className="flex w-11 shrink-0 flex-col items-center gap-1 border-r border-border py-2"
    >
      {entries.map((entry) => (
        <Tooltip key={entry.label}>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label={entry.label}
                onClick={entry.run}
              />
            }
          >
            <entry.icon />
          </TooltipTrigger>
          <TooltipPopup side="right">{entry.label}</TooltipPopup>
        </Tooltip>
      ))}
    </nav>
  );
}

/** A board thread's chat in a slide-over; Esc or the backdrop closes it. */
function ThreadDrawer({
  threadRef,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly onClose: () => void;
}) {
  const router = useRouter();
  return (
    <Sheet open={threadRef !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <SheetPopup
        side="right"
        showCloseButton={false}
        className="h-full w-[min(56vw,56rem)] max-w-none min-w-96 max-[760px]:w-[92vw] max-[760px]:min-w-0"
      >
        {threadRef ? (
          <>
            <div className="flex shrink-0 items-center justify-end gap-1 border-b border-border px-2 py-1">
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() => {
                  onClose();
                  void router.navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(threadRef),
                  });
                }}
              >
                <ExternalLinkIcon />
                Open full
              </Button>
              <Button size="icon-xs" variant="ghost-muted" aria-label="Close" onClick={onClose}>
                <XIcon />
              </Button>
            </div>
            <div
              className="relative flex min-h-0 flex-1 flex-col [&_.chat-markdown]:text-base [&_.chat-markdown]:leading-normal"
              data-orchestrator-drawer=""
            >
              <ChatView
                key={scopedThreadKey(threadRef)}
                environmentId={threadRef.environmentId}
                threadId={threadRef.threadId}
                routeKind="server"
                reserveTitleBarControlInset={false}
                exowattEmbedded
              />
            </div>
          </>
        ) : null}
      </SheetPopup>
    </Sheet>
  );
}

const GROUP_LABEL: Record<OrchestratorBoardGroupId, string> = {
  needs: "Needs you",
  errors: "Errors",
  working: "Working",
  done: "Done",
  quiet: "quiet",
};

function OrchestratorBoard({
  shells,
  orchestrator,
  onOpen,
}: {
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  readonly orchestrator: EnvironmentThreadShell;
  readonly onOpen: (ref: ScopedThreadRef) => void;
}) {
  const environmentId = orchestrator.environmentId;
  const signalsEnabled = useEnvironmentSettings(
    environmentId,
    (settings) => settings.exowattThreadSignals,
  );
  const updateEnvironmentSettings = useUpdateEnvironmentSettings(environmentId);
  const query = useEnvironmentQuery(
    exowattThreadSignalsEnvironment.signals({ environmentId, input: {} }),
  );
  const ack = useAtomCommand(exowattThreadSignalsEnvironment.ack, { reportFailure: false });
  const signals = query.data?.signals ?? NO_SIGNALS;
  const groups = groupOrchestratorBoard(buildOrchestratorBoard({ shells, signals, orchestrator }));
  const [collapsed, setCollapsed] = useState<ReadonlySet<OrchestratorBoardGroupId>>(
    () => new Set(["quiet"]),
  );
  const ackIds = (ids: ReadonlyArray<string>) => {
    if (ids.length > 0) void ack({ environmentId, input: { ids: [...ids] } });
  };
  // Groups the user opened or closed by hand; the overflow fold leaves them alone.
  const [touched, setTouched] = useState<ReadonlySet<OrchestratorBoardGroupId>>(() => new Set());
  const sectionRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  // A group that overflowed right after reopening stays folded, so the fold never flickers.
  const reopened = useRef<OrchestratorBoardGroupId | null>(null);
  const bounced = useRef(new Set<OrchestratorBoardGroupId>());
  const foldOverflow = useEffectEvent(() => {
    const section = sectionRef.current;
    const content = contentRef.current;
    if (!section || !content) return;
    const present = (id: OrchestratorBoardGroupId) => groups.some((group) => group.id === id);
    if (section.scrollHeight > section.clientHeight + 1) {
      if (reopened.current) bounced.current.add(reopened.current);
      reopened.current = null;
      const victim = FOLD_ORDER.find((id) => present(id) && !collapsed.has(id) && !touched.has(id));
      if (victim) setCollapsed((current) => new Set([...current, victim]));
      return;
    }
    // Room to spare: reopen the last group folded, if its rows (~56px each) fit.
    const free = section.clientHeight - content.offsetHeight;
    const candidate = FOLD_ORDER.toReversed().find(
      (id) =>
        present(id) &&
        collapsed.has(id) &&
        id !== "quiet" &&
        !touched.has(id) &&
        !bounced.current.has(id),
    );
    const rows = groups.find((group) => group.id === candidate)?.cards.length ?? 0;
    if (candidate && rows * 56 < free) {
      reopened.current = candidate;
      setCollapsed((current) => {
        const next = new Set(current);
        next.delete(candidate);
        return next;
      });
    }
  });
  // Rather than scroll, fold the lowest open group into its one-line summary.
  useEffect(() => {
    const section = sectionRef.current;
    const content = contentRef.current;
    if (!section || !content) return;
    return observeResize([section, content], () => foldOverflow());
  }, []);
  const toggle = (id: OrchestratorBoardGroupId) => {
    setTouched((current) => new Set([...current, id]));
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <section
      ref={sectionRef}
      aria-label="Threads"
      data-genui=""
      className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-y-contain bg-gu-canvas p-3"
    >
      <div ref={contentRef} className="flex min-w-0 flex-col gap-3">
        {signalsEnabled ? null : (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground">
            <span>Thread signals are off on this server, so agents cannot report here yet.</span>
            <Button
              size="xs"
              variant="outline"
              onClick={() => updateEnvironmentSettings({ exowattThreadSignals: true })}
            >
              Turn on
            </Button>
          </div>
        )}
        <GeneratedViews
          panels={orchestratorPanels(signals)}
          environmentId={environmentId}
          onDismiss={(id) => ackIds([id])}
        />
        {groups.length === 0 ? (
          <p className="px-1 text-sm text-muted-foreground">No other open threads.</p>
        ) : (
          groups.map((group) => {
            const isCollapsed = collapsed.has(group.id);
            return (
              <div
                key={group.id}
                data-orchestrator-group={group.id}
                className="flex flex-col gap-0.5"
              >
                <button
                  type="button"
                  aria-expanded={!isCollapsed}
                  onClick={() => toggle(group.id)}
                  className="flex h-7 items-center gap-1.5 rounded-md px-1 text-left text-xs font-semibold tracking-wide text-muted-foreground uppercase hover:bg-accent/60 hover:text-foreground"
                >
                  <ChevronRightIcon
                    className={cn("size-3.5 transition-transform", !isCollapsed && "rotate-90")}
                  />
                  <span aria-hidden className={cn("h-3 w-1 rounded-full", GROUP_DOT[group.id])} />
                  {group.id === "quiet" ? "Quiet" : GROUP_LABEL[group.id]}
                  <span className="rounded-full bg-muted px-1.5 text-2xs leading-4 text-foreground tabular-nums">
                    {group.cards.length}
                  </span>
                </button>
                {isCollapsed ? null : (
                  <ul className="flex flex-col gap-0.5">
                    {group.cards.map((card) => (
                      <BoardRow
                        key={card.thread.id}
                        card={card}
                        group={group.id}
                        onAck={ackIds}
                        onOpen={onOpen}
                      />
                    ))}
                  </ul>
                )}
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}

/**
 * The newest generated view at full width, sized to its content. Older views
 * stay one click away; picking one pins it until "Latest" is picked again.
 */
function GeneratedViews({
  panels,
  environmentId,
  onDismiss,
}: {
  readonly panels: ReadonlyArray<ExowattThreadSignal>;
  readonly environmentId: EnvironmentThreadShell["environmentId"];
  readonly onDismiss: (id: string) => void;
}) {
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  if (panels.length === 0) return null;
  const pinned = panels.find((panel) => panel.id === pinnedId) ?? null;
  const shown = pinned ?? panels[0]!;
  return (
    <div data-orchestrator-panel={shown.id} className="flex min-w-0 shrink-0 flex-col gap-2 pb-1">
      <div className="flex min-w-0 items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate text-lg leading-7 font-semibold tracking-tight">
          {shown.title}
        </h2>
        {pinned ? <PinIcon aria-label="Pinned" className="size-3.5 text-muted-foreground" /> : null}
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label="Dismiss view"
          onClick={() => {
            if (pinned) setPinnedId(null);
            onDismiss(shown.id);
          }}
        >
          <XIcon />
        </Button>
      </div>
      {panels.length > 1 ? (
        <div className="flex min-w-0 flex-wrap gap-1" aria-label="Earlier views">
          <Button
            size="xs"
            variant={pinned ? "ghost-muted" : "ghost"}
            onClick={() => setPinnedId(null)}
          >
            Latest
          </Button>
          {panels.slice(1).map((panel) => (
            <Button
              key={panel.id}
              size="xs"
              variant={pinned?.id === panel.id ? "ghost" : "ghost-muted"}
              onClick={() => setPinnedId(panel.id)}
              className="max-w-48"
            >
              <span className="truncate">{panel.title}</span>
              {/* Same-titled views (a sweep re-run) are told apart by their time. */}
              {panels.filter((other) => other.title === panel.title).length > 1 ? (
                <span className="text-muted-foreground tabular-nums">
                  {new Date(panel.createdAt).toLocaleTimeString([], {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </span>
              ) : null}
            </Button>
          ))}
        </div>
      ) : null}
      {shown.ui ? <GenUiPanel ui={shown.ui} environmentId={environmentId} /> : null}
    </div>
  );
}

/** A signal's one line; its detail, when it has one, shows on hover. */
function SignalLine({
  signal,
  className,
}: {
  readonly signal: ExowattThreadSignal;
  readonly className: string;
}) {
  const line = (
    <span className={cn("min-w-0 flex-1 truncate", className)}>
      {tidyEmoji(signal.title, false)}
    </span>
  );
  if (signal.detail === null) return line;
  return (
    <Tooltip>
      <TooltipTrigger render={line} />
      <TooltipPopup side="top" className="max-w-sm whitespace-pre-wrap">
        {signal.detail}
      </TooltipPopup>
    </Tooltip>
  );
}

const GROUP_DOT: Record<OrchestratorBoardGroupId, string> = {
  needs: "bg-warning",
  errors: "bg-error",
  working: "bg-info",
  done: "bg-success",
  quiet: "bg-muted-foreground/40",
};

/** Which groups fold first when the column overflows; Needs you goes last. */
const FOLD_ORDER: ReadonlyArray<OrchestratorBoardGroupId> = [
  "quiet",
  "done",
  "working",
  "errors",
  "needs",
];

/** A thread's one icon: its title's leading emoji, else its P3 icon. */
function ThreadChip({
  thread,
  emoji,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly emoji: string | null;
}) {
  const icon = useExowattThreadIconName(thread.environmentId, thread.id, thread.title);
  return (
    <span
      aria-hidden
      className="grid size-5 shrink-0 place-items-center rounded-md bg-muted text-xs leading-none text-muted-foreground"
    >
      {emoji ?? <ExowattFontAwesomeGlyph icon={icon} className="size-3" />}
    </span>
  );
}

const BoardRow = memo(function BoardRow({
  card,
  group,
  onAck,
  onOpen,
}: {
  readonly card: OrchestratorBoardCard;
  readonly group: OrchestratorBoardGroupId;
  readonly onAck: (ids: ReadonlyArray<string>) => void;
  readonly onOpen: (ref: ScopedThreadRef) => void;
}) {
  const { settleThread } = useThreadActions();
  const ref = scopeThreadRef(card.thread.environmentId, card.thread.id);
  const open = () => onOpen(ref);
  const settle = () => {
    void settleThread(ref).then((result) => {
      if (result._tag === "Success") onAck(card.signalIds);
    });
  };
  const final = card.final;
  const titleParts = splitLeadingEmoji(card.thread.title);
  const waitingOnReply =
    group === "needs" &&
    card.yellows.length === 0 &&
    (card.status === "input" || card.status === "approval");

  return (
    <li
      data-orchestrator-thread={card.thread.id}
      className={cn(
        "flex min-w-0 flex-col gap-1 rounded-lg px-2.5 py-1.5",
        group === "quiet" ? "py-1" : "gu-card",
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <ThreadChip thread={card.thread} emoji={titleParts.emoji} />
        <button
          type="button"
          onClick={open}
          className={cn(
            "min-w-0 flex-1 truncate text-left text-sm hover:underline",
            group === "quiet" ? "text-muted-foreground" : "font-medium",
          )}
        >
          {titleParts.rest}
          {card.status === "working" ? (
            <span aria-label="Working" className="text-muted-foreground">
              {" "}
              …
            </span>
          ) : null}
        </button>
        {group === "quiet" || (group === "done" && final === null) ? (
          <Button size="xs" variant="ghost-muted" onClick={settle}>
            Settle
          </Button>
        ) : null}
      </div>
      {card.yellows.map((signal) => (
        <div key={signal.id} className="flex min-w-0 items-center gap-1.5 pl-4">
          <SignalLine signal={signal} className="text-xs text-foreground" />
          <Button size="xs" variant="outline" onClick={open}>
            Reply
          </Button>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="Mark done"
            onClick={() => onAck([signal.id])}
          >
            <CheckIcon />
          </Button>
        </div>
      ))}
      {waitingOnReply ? (
        <div className="flex min-w-0 items-center gap-1.5 pl-4">
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            Waiting on your reply
          </span>
          <Button size="xs" variant="outline" onClick={open}>
            Reply
          </Button>
        </div>
      ) : null}
      {final ? (
        <div className="flex min-w-0 items-center gap-1.5 pl-4">
          <SignalLine
            signal={final}
            className={cn(
              "text-xs",
              final.lane === "green" ? "text-muted-foreground" : "text-foreground",
            )}
          />
          {final.lane === "green" ? (
            <Button size="xs" variant="outline" onClick={settle}>
              <CheckIcon />
              Settle
            </Button>
          ) : (
            <>
              <Button size="xs" variant="outline" onClick={open}>
                Open
              </Button>
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label="Dismiss"
                onClick={() => onAck([final.id])}
              >
                <XIcon />
              </Button>
            </>
          )}
        </div>
      ) : null}
    </li>
  );
});
