import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { ProviderApprovalDecision, ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { BotIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { isElectron } from "../../env";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useRightPanelStore } from "../../rightPanelStore";
import {
  useProjects,
  useThreadDetail,
  useThreadShell,
  useThreadStatus,
} from "../../state/entities";
import { useExowattCommandCenterSources } from "../../state/exowattCommandCenter";
import {
  buildCommandCenterAgentCards,
  buildCommandCenterInbox,
  isRelayThread,
  sameThread,
  selectDefaultFocusedThread,
  selectRouteTargets,
  summarizeCommandCenter,
  threadKey,
  type ExowattCommandCenterAgentCard,
  type ExowattCommandCenterInboxItem,
} from "../../state/exowattCommandCenter.logic";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { resolveThreadSyncPhase } from "../../threadSync";
import {
  resolveRouteTargets,
  ROUTE_ALL,
  type ExowattRouteSelection,
  type ExowattRouteTarget,
} from "../../lib/exowattRouteDirective";
import ChatView, { type ChatViewCommandCenterProps } from "../ChatView";
import { toastManager } from "../ui/toast";
import { SidebarInset } from "../ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  ExowattCommandCenterRail,
  type ExowattCommandCenterDutyActions,
} from "./ExowattCommandCenterRail";
import { ExowattCommandCenterRouteControl } from "./ExowattCommandCenterRouteControl";
import { useExowattCommandCenterFocus } from "./useExowattAgentsView";

/**
 * The Command Center: the focused thread's chat in the center — the ordinary
 * ChatView, embedded — and a calm rail on the right with what needs a human
 * and every tracked thread as an agent with its subagents nested beneath.
 *
 * Every thread is the same kind of thing; the focused one is simply the one
 * whose chat is open. Focus is device local and survives reloads.
 */
export function ExowattCommandCenterPage() {
  const navigate = useNavigate();
  const sources = useExowattCommandCenterSources();
  const projects = useProjects();
  const nowMinute = useNowMinute();
  // Minute-granular clock: ages only need to move that often.
  const now = useMemo(() => Date.now(), [nowMinute]);
  const respondToApproval = useAtomCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const respondToUserInput = useAtomCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const setSupervision = useAtomCommand(threadEnvironment.setSupervision, {
    reportFailure: false,
  });
  const clearSupervision = useAtomCommand(threadEnvironment.clearSupervision, {
    reportFailure: false,
  });
  const [respondingInboxKeys, setRespondingInboxKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [optimisticallyResolvedInboxKeys, setOptimisticallyResolvedInboxKeys] = useState<
    ReadonlySet<string>
  >(() => new Set());

  const [storedFocus, setStoredFocus] = useExowattCommandCenterFocus();
  const storedShell = useThreadShell(storedFocus);
  const defaultFocus = useMemo(() => selectDefaultFocusedThread(sources), [sources]);
  const focused = storedShell !== null ? storedFocus : defaultFocus;

  // A remembered thread that no longer exists must not pin the page to nothing.
  useEffect(() => {
    if (storedFocus !== null && storedShell === null && sources.length > 0) setStoredFocus(null);
  }, [setStoredFocus, sources.length, storedFocus, storedShell]);
  // The default is chosen once and then remembered: without this, a relay
  // dispatching a new thread would pull the chat over to that thread.
  useEffect(() => {
    if (storedFocus === null && defaultFocus !== null) setStoredFocus(defaultFocus);
  }, [defaultFocus, setStoredFocus, storedFocus]);

  const cards = useMemo(
    () => buildCommandCenterAgentCards({ sources, projects, focused, now }),
    [focused, now, projects, sources],
  );
  const inbox = useMemo(() => buildCommandCenterInbox({ sources, now }), [now, sources]);
  const visibleInbox = useMemo(
    () => inbox.filter((item) => !optimisticallyResolvedInboxKeys.has(item.key)),
    [inbox, optimisticallyResolvedInboxKeys],
  );
  const pulse = useMemo(() => summarizeCommandCenter(cards, visibleInbox), [cards, visibleInbox]);
  // Empty unless the focused thread is a relay; the chat then grows a Route-to line.
  const routeTargets = useMemo(
    () => selectRouteTargets({ cards, sources, focused }),
    [cards, focused, sources],
  );

  const focusThread = useCallback(
    (ref: ScopedThreadRef) => {
      if (!sameThread(ref, focused)) setStoredFocus(ref);
    },
    [focused, setStoredFocus],
  );
  const openThread = useCallback(
    (ref: ScopedThreadRef) => {
      useRightPanelStore.getState().open(ref, "agents");
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: ref.environmentId, threadId: ref.threadId },
      });
    },
    [navigate],
  );

  const beginInboxResponse = useCallback((key: string) => {
    setRespondingInboxKeys((current) => new Set(current).add(key));
    setOptimisticallyResolvedInboxKeys((current) => new Set(current).add(key));
  }, []);
  const finishInboxResponse = useCallback((key: string, succeeded: boolean) => {
    setRespondingInboxKeys((current) => {
      const next = new Set(current);
      next.delete(key);
      return next;
    });
    if (!succeeded) {
      setOptimisticallyResolvedInboxKeys((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  }, []);
  const reportResponseFailure = useCallback(
    (result: AtomCommandResult<unknown, unknown>, fallback: string) => {
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: fallback,
        description: error instanceof Error ? error.message : fallback,
      });
    },
    [],
  );

  const respondToInboxApproval = useCallback(
    async (item: ExowattCommandCenterInboxItem, decision: ProviderApprovalDecision) => {
      if (item.approval === null || respondingInboxKeys.has(item.key)) return;
      beginInboxResponse(item.key);
      const result = await respondToApproval({
        environmentId: item.threadRef.environmentId,
        input: {
          threadId: item.threadRef.threadId,
          requestId: item.approval.requestId,
          decision,
        },
      });
      const succeeded = result._tag === "Success";
      finishInboxResponse(item.key, succeeded);
      if (!succeeded) reportResponseFailure(result, "Could not submit approval decision");
    },
    [
      beginInboxResponse,
      finishInboxResponse,
      reportResponseFailure,
      respondToApproval,
      respondingInboxKeys,
    ],
  );

  const respondToInboxQuestion = useCallback(
    async (item: ExowattCommandCenterInboxItem, questionId: string, answer: string) => {
      if (item.userInput === null || respondingInboxKeys.has(item.key)) return;
      beginInboxResponse(item.key);
      const result = await respondToUserInput({
        environmentId: item.threadRef.environmentId,
        input: {
          threadId: item.threadRef.threadId,
          requestId: item.userInput.requestId,
          answers: { [questionId]: answer },
        },
      });
      const succeeded = result._tag === "Success";
      finishInboxResponse(item.key, succeeded);
      if (!succeeded) reportResponseFailure(result, "Could not answer thread question");
    },
    [
      beginInboxResponse,
      finishInboxResponse,
      reportResponseFailure,
      respondToUserInput,
      respondingInboxKeys,
    ],
  );

  const [releasingHoldKeys, setReleasingHoldKeys] = useState<ReadonlySet<string>>(() => new Set());
  const releaseHold = useCallback(
    async (card: ExowattCommandCenterAgentCard) => {
      if (card.supervision === null || releasingHoldKeys.has(card.key)) return;
      setReleasingHoldKeys((current) => new Set(current).add(card.key));
      // Re-sending the current policy clears the hold and resets the
      // per-step counters; the supervisor picks the thread back up.
      const result = await setSupervision({
        environmentId: card.threadRef.environmentId,
        input: {
          threadId: card.threadRef.threadId,
          supervisorThreadId: card.supervision.supervisor?.threadRef.threadId ?? null,
          policy: card.supervision.policy,
        },
      });
      setReleasingHoldKeys((current) => {
        const next = new Set(current);
        next.delete(card.key);
        return next;
      });
      if (result._tag !== "Success") reportResponseFailure(result, "Could not release the hold");
    },
    [releasingHoldKeys, reportResponseFailure, setSupervision],
  );

  // Duties: keep-alive on/off and the policy knobs. A policy change goes
  // through the same set command, which also clears any hold — the user
  // touched the rule, so the supervisor gets another go.
  const [dutyBusyKeys, setDutyBusyKeys] = useState<ReadonlySet<string>>(() => new Set());
  const runDuty = useCallback(
    async (
      card: ExowattCommandCenterAgentCard,
      run: () => Promise<AtomCommandResult<unknown, unknown>>,
      failure: string,
    ) => {
      if (dutyBusyKeys.has(card.key)) return;
      setDutyBusyKeys((current) => new Set(current).add(card.key));
      const result = await run();
      setDutyBusyKeys((current) => {
        const next = new Set(current);
        next.delete(card.key);
        return next;
      });
      if (result._tag !== "Success") reportResponseFailure(result, failure);
    },
    [dutyBusyKeys, reportResponseFailure],
  );
  const focusedIsRelay = useMemo(
    () => cards.some((card) => card.relation === "focused" && card.isRelay),
    [cards],
  );
  const duties = useMemo<ExowattCommandCenterDutyActions>(
    () => ({
      busyKeys: dutyBusyKeys,
      onKeepAlive: (card) =>
        runDuty(
          card,
          () =>
            setSupervision({
              environmentId: card.threadRef.environmentId,
              input: {
                threadId: card.threadRef.threadId,
                // Attributed to the relay in view when there is one; by hand otherwise.
                supervisorThreadId: focusedIsRelay ? (focused?.threadId ?? null) : null,
              },
            }),
          "Could not keep the thread alive",
        ),
      onStopKeepAlive: (card) =>
        runDuty(
          card,
          () =>
            clearSupervision({
              environmentId: card.threadRef.environmentId,
              input: { threadId: card.threadRef.threadId },
            }),
          "Could not stop keeping the thread alive",
        ),
      onChangePolicy: (card, patch) =>
        runDuty(
          card,
          () =>
            setSupervision({
              environmentId: card.threadRef.environmentId,
              input: {
                threadId: card.threadRef.threadId,
                supervisorThreadId: card.supervision?.supervisor?.threadRef.threadId ?? null,
                policy: patch,
              },
            }),
          "Could not change the duty",
        ),
    }),
    [clearSupervision, dutyBusyKeys, focused, focusedIsRelay, runDuty, setSupervision],
  );

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground isolate">
      <div className="flex min-h-0 min-w-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {focused ? (
            <FocusedThreadChat
              key={threadKey(focused)}
              threadRef={focused}
              routeTargets={routeTargets}
            />
          ) : (
            <EmptyCenter />
          )}
        </div>
        <ExowattCommandCenterRail
          pulse={pulse}
          inbox={visibleInbox}
          cards={cards}
          focused={focused}
          respondingInboxKeys={respondingInboxKeys}
          releasingHoldKeys={releasingHoldKeys}
          onRespondToApproval={respondToInboxApproval}
          onRespondToQuestion={respondToInboxQuestion}
          onReleaseHold={releaseHold}
          duties={duties}
          onFocus={focusThread}
          onOpen={openThread}
          className="w-[400px] shrink-0"
        />
      </div>
    </SidebarInset>
  );
}

/**
 * Mirrors the thread route: the same sync-phase plumbing, plus — for a relay —
 * the Route-to line that decides where the next message is forwarded. The
 * choice is per relay and defaults to every connected thread.
 */
function FocusedThreadChat({
  threadRef,
  routeTargets,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly routeTargets: ReadonlyArray<ExowattRouteTarget>;
}) {
  const shell = useThreadShell(threadRef);
  const detail = useThreadDetail(threadRef);
  const status = useThreadStatus(threadRef);
  const threadSyncPhase = resolveThreadSyncPhase({
    detailExists: detail !== null,
    shellExists: shell !== null,
    status,
  });
  const [route, setRoute] = useState<ExowattRouteSelection>(ROUTE_ALL);
  const isRelay = shell !== null && isRelayThread(shell);
  const commandCenter = useMemo<ChatViewCommandCenterProps | null>(
    () =>
      isRelay
        ? {
            routeTargets: resolveRouteTargets(route, routeTargets),
            composerAccessory: (
              <ExowattCommandCenterRouteControl
                connected={routeTargets}
                selection={route}
                onSelectionChange={setRoute}
              />
            ),
          }
        : null,
    [isRelay, route, routeTargets],
  );
  if (shell === null) return null;
  return (
    <ChatView
      environmentId={threadRef.environmentId}
      threadId={threadRef.threadId}
      routeKind="server"
      surface="command-center"
      commandCenter={commandCenter}
      threadSyncPhase={threadSyncPhase}
    />
  );
}

function EmptyCenter() {
  return (
    <>
      <WorkspacePageHeader electron={isElectron}>
        <div className="flex w-full min-w-0 items-center gap-3">
          <WorkspaceBreadcrumb ariaLabel="Command center breadcrumb" className="min-w-0">
            <WorkspaceBreadcrumbItem current>
              <h1>Command center</h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
        </div>
      </WorkspacePageHeader>
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <BotIcon className="size-6 text-muted-foreground/60" />
        <p className="text-sm font-medium">No thread in view</p>
        <p className="max-w-sm text-xs text-muted-foreground">
          Start a thread, or pick one from the rail once something is running.
        </p>
      </div>
    </>
  );
}
