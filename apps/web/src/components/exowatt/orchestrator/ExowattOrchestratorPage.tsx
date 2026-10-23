/**
 * Exowatt: /orchestrator, the experimental Orchestrator tab
 * (`exowatt.orchestratorTab`). The top half is a live board of every open
 * thread in the orchestrator's environment with its green/yellow/red signals;
 * the bottom half is the orchestrator thread's own chat, without a right
 * panel. Everything arrives on existing subscriptions (thread shells, the
 * signal feed), so the page never polls.
 */
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ExowattThreadSignal, ScopedThreadRef } from "@t3tools/contracts";
import { Navigate, useRouter } from "@tanstack/react-router";
import { CheckIcon, XIcon } from "lucide-react";
import { memo, type ReactNode } from "react";

import { isElectron } from "../../../env";
import {
  updateClientSettings,
  useClientSettings,
  useEnvironmentSettings,
  useUpdateEnvironmentSettings,
} from "../../../hooks/useSettings";
import { useThreadActions } from "../../../hooks/useThreadActions";
import { cn } from "../../../lib/utils";
import { useThreadShells } from "../../../state/entities";
import { exowattThreadSignalsEnvironment } from "../../../state/exowattThreadSignals";
import { useEnvironmentQuery } from "../../../state/query";
import { useAtomCommand } from "../../../state/use-atom-command";
import { buildThreadRouteParams } from "../../../threadRoutes";
import ChatView from "../../ChatView";
import { Button } from "../../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { SidebarInset } from "../../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";
import { GenUiView } from "../genui/GenUiView";
import {
  buildOrchestratorBoard,
  type OrchestratorBoardCard,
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

function OrchestratorPageContent() {
  const shells = useThreadShells();
  const chosen = useClientSettings((settings) => settings["exowatt.orchestratorThread"]);
  const orchestrator = resolveOrchestratorThread(shells, chosen);
  const candidates = orchestratorCandidates(shells);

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

        {orchestrator ? (
          <>
            <OrchestratorBoard shells={shells} orchestrator={orchestrator} />
            <div className="relative flex min-h-0 flex-1 border-t border-border">
              <ChatView
                key={scopedThreadKey(scopeThreadRef(orchestrator.environmentId, orchestrator.id))}
                environmentId={orchestrator.environmentId}
                threadId={orchestrator.id}
                routeKind="server"
                reserveTitleBarControlInset={false}
                exowattEmbedded
              />
            </div>
          </>
        ) : (
          <p className="p-6 text-sm text-muted-foreground">
            Pin your orchestrator thread, or pick one above.
          </p>
        )}
      </div>
    </SidebarInset>
  );
}

function OrchestratorBoard({
  shells,
  orchestrator,
}: {
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  readonly orchestrator: EnvironmentThreadShell;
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
  const cards = buildOrchestratorBoard({ shells, signals, orchestrator });
  const panels = orchestratorPanels(signals);
  const ackIds = (ids: ReadonlyArray<string>) => {
    if (ids.length > 0) void ack({ environmentId, input: { ids: [...ids] } });
  };

  return (
    <section
      aria-label="Threads"
      className="max-h-[55%] shrink-0 overflow-y-auto overscroll-y-contain px-3 py-3 sm:px-4"
    >
      {signalsEnabled ? null : (
        <div className="mb-2 flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground">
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
      {panels.length > 0 ? (
        <ul className="mb-2 grid grid-cols-1 gap-2 lg:grid-cols-2">
          {panels.map((panel) => (
            <li
              key={panel.id}
              data-orchestrator-panel={panel.id}
              className="flex max-h-96 min-w-0 flex-col gap-2 overflow-y-auto rounded-lg border border-border bg-card px-3 py-2"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-sm font-semibold">{panel.title}</span>
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label="Dismiss panel"
                  onClick={() => ackIds([panel.id])}
                >
                  <XIcon />
                </Button>
              </div>
              {panel.ui ? <GenUiView spec={panel.ui} environmentId={environmentId} /> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {cards.length === 0 ? (
        <p className="px-1 text-sm text-muted-foreground">No other open threads.</p>
      ) : (
        <ul className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
          {cards.map((card) => (
            <BoardCard key={card.thread.id} card={card} onAck={ackIds} />
          ))}
        </ul>
      )}
    </section>
  );
}

const STATUS_DOT: Record<string, string> = {
  approval: "bg-warning",
  input: "bg-warning",
  failed: "bg-error",
  limited: "bg-error",
  waiting: "bg-muted-foreground/50",
  ready: "bg-muted-foreground/30",
};

/** A signal's clickable line; its detail, when it has one, shows on hover. */
function SignalButton({
  signal,
  onClick,
  className,
  children,
}: {
  readonly signal: ExowattThreadSignal;
  readonly onClick: () => void;
  readonly className: string;
  readonly children: ReactNode;
}) {
  if (signal.detail === null) {
    return (
      <button type="button" onClick={onClick} className={className}>
        {children}
      </button>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger render={<button type="button" onClick={onClick} className={className} />}>
        {children}
      </TooltipTrigger>
      <TooltipPopup side="top" className="max-w-sm whitespace-pre-wrap">
        {signal.detail}
      </TooltipPopup>
    </Tooltip>
  );
}

const BoardCard = memo(function BoardCard({
  card,
  onAck,
}: {
  readonly card: OrchestratorBoardCard;
  readonly onAck: (ids: ReadonlyArray<string>) => void;
}) {
  const router = useRouter();
  const { settleThread } = useThreadActions();
  const ref = scopeThreadRef(card.thread.environmentId, card.thread.id);
  const open = () =>
    void router.navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  const settle = () => {
    void settleThread(ref).then((result) => {
      if (result._tag === "Success") onAck(card.signalIds);
    });
  };
  const final = card.final;

  return (
    <li
      data-orchestrator-thread={card.thread.id}
      className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border bg-card px-3 py-2"
    >
      <div className="flex min-w-0 items-center gap-2">
        {card.status === "working" ? (
          <span aria-label="Working" className="w-3 shrink-0 text-xs text-muted-foreground">
            …
          </span>
        ) : (
          <span
            aria-label={card.status}
            className={cn("size-2 shrink-0 rounded-full", STATUS_DOT[card.status])}
          />
        )}
        <button
          type="button"
          onClick={open}
          className="min-w-0 flex-1 truncate text-left text-sm font-medium hover:underline"
        >
          {card.thread.title}
        </button>
        {final ? (
          <span
            className={cn(
              "shrink-0 rounded-full px-2 py-0.5 text-2xs font-medium",
              final.lane === "green"
                ? "bg-success/14 text-success-foreground"
                : "bg-error/14 text-error-foreground",
            )}
          >
            {final.lane === "green" ? "🟢 Done" : "🔴 Error"}
          </span>
        ) : null}
      </div>
      {final ? (
        <div className="flex min-w-0 items-center gap-2">
          <SignalButton
            signal={final}
            onClick={open}
            className="min-w-0 flex-1 truncate text-left text-xs text-muted-foreground hover:text-foreground"
          >
            {final.title}
          </SignalButton>
          {final.lane === "green" ? (
            <Button size="xs" variant="outline" onClick={settle}>
              <CheckIcon />
              Settle
            </Button>
          ) : (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label="Dismiss"
              onClick={() => onAck([final.id])}
            >
              <XIcon />
            </Button>
          )}
        </div>
      ) : null}
      {card.yellows.length > 0 ? (
        <div className="flex min-w-0 flex-wrap gap-1">
          {card.yellows.map((signal) => (
            <span
              key={signal.id}
              className="flex max-w-full min-w-0 items-center rounded-full bg-warning/14 text-warning-foreground"
            >
              <SignalButton
                signal={signal}
                onClick={open}
                className="min-w-0 truncate py-0.5 pl-2 text-left text-xs"
              >
                🟡 {signal.title}
              </SignalButton>
              <button
                type="button"
                aria-label="Done"
                onClick={() => onAck([signal.id])}
                className="shrink-0 rounded-full px-1.5 py-0.5 opacity-60 hover:opacity-100"
              >
                <XIcon className="size-3" />
              </button>
            </span>
          ))}
        </div>
      ) : null}
    </li>
  );
});
