// Exowatt distro: the composer's "these MCP servers need sign-in" banner.
//
// The active thread's harness session reported which of its MCP servers have
// no working credential (`exowatt.mcp-servers.updated` activities, folded by
// `deriveMcpAuthSnapshot`). The banner only appears once a tool of one of
// those servers actually failed on auth in this thread (`failedInThread`,
// narrowed by `promptedMcpAuthSnapshot`); the session-start inventory of
// signed-out servers is Customize › MCP's business, not the composer's, and a
// new thread should never open onto a wall of Connect buttons.
// Each listed row gets a Connect button that runs the
// harness's own login through the server (`harnessMcp.connect`: `claude mcp
// login`, `codex mcp login`, `phi mcp login`), the same call Customize › MCP
// makes. A login lands in the harness's credential store, not in the running
// session, so once one succeeds the banner offers Restart session.
import type { EnvironmentId, ExowattMcpServersHarness, ThreadId } from "@t3tools/contracts";
import type { OrchestrationThreadActivity } from "@t3tools/contracts";
import {
  ExternalLinkIcon,
  KeyRoundIcon,
  LoaderIcon,
  RefreshCwIcon,
  RotateCcwIcon,
} from "lucide-react";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";

import {
  deriveMcpAuthSnapshot,
  mcpAuthDismissKey,
  mcpHarnessLabel,
  mcpLoginCommand,
  promptedMcpAuthSnapshot,
  type McpAuthServerRow,
  type McpAuthSnapshot,
} from "../../lib/exowattMcpAuth";
import { cn } from "../../lib/utils";
import { exowattHarnessConfigEnvironment } from "../../state/exowattHarnessConfig";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { ExowattConnectorIcon } from "../exowatt-customize/ExowattConnectorIcon";
import { describeClaudeLoginOutcome } from "../exowatt-customize/exowattClaudeMcp.logic";
import { connectorDisplayName } from "../exowatt-customize/exowattConnectorIcon.logic";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerBanner } from "./ComposerBanner";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

const EMPTY_OUTCOMES: ReadonlyMap<string, McpConnectOutcome> = new Map();

// Dismissals are keyed by harness + the servers needing a login (not by
// thread), so closing the notice once hides it in every thread that has the
// same thing to say; a new server needing auth, or a tool failing on auth
// mid-thread, is a new key and shows again. In-memory: a reload starts over.
const dismissedKeys = new Set<string>();
const dismissListeners = new Set<() => void>();
let dismissVersion = 0;
function dismissMcpAuthKey(key: string) {
  dismissedKeys.add(key);
  dismissVersion += 1;
  for (const listener of dismissListeners) listener();
}
function subscribeDismissals(listener: () => void) {
  dismissListeners.add(listener);
  return () => {
    dismissListeners.delete(listener);
  };
}

/** What one Connect click ended as, kept per server until the snapshot moves on. */
export type McpConnectOutcome =
  | { readonly kind: "connecting" }
  | { readonly kind: "connected"; readonly message: string | null }
  | { readonly kind: "handed-off"; readonly message: string }
  | { readonly kind: "error"; readonly message: string };

/**
 * "Connected" for a login that finished here; "handed off" when the harness
 * sent the person to a browser page and returned (a claude.ai connector), so
 * the row says what to do next instead of claiming success.
 */
export function describeMcpConnectResult(
  harness: ExowattMcpServersHarness,
  result:
    | {
        readonly _tag: "Success";
        readonly value: {
          readonly connected: boolean;
          readonly error: string | null;
          readonly authorizationUrl?: string | null | undefined;
          readonly detail?: string | null | undefined;
        };
      }
    | { readonly _tag: string },
): McpConnectOutcome {
  if (result._tag !== "Success" || !("value" in result)) {
    return { kind: "error", message: `P3 could not start ${mcpHarnessLabel(harness)} MCP login.` };
  }
  if (harness === "claude") {
    const outcome = describeClaudeLoginOutcome(result.value);
    if (outcome.kind === "error") return { kind: "error", message: outcome.message };
    return result.value.detail || result.value.authorizationUrl
      ? { kind: "handed-off", message: outcome.message }
      : { kind: "connected", message: null };
  }
  if (result.value.connected) return { kind: "connected", message: null };
  return {
    kind: "error",
    message: result.value.error ?? `${mcpHarnessLabel(harness)} MCP login did not complete.`,
  };
}

/** The banner's headline. */
export function mcpAuthBannerTitle(snapshot: McpAuthSnapshot): string {
  const count = snapshot.needsAuth.length;
  if (count === 1) {
    return `${connectorDisplayName(snapshot.needsAuth[0]!.name)} needs sign-in`;
  }
  return `${count} MCP servers need sign-in`;
}

export function mcpAuthBannerDescription(snapshot: McpAuthSnapshot): string {
  const failed = snapshot.needsAuth.filter((row) => row.failedInThread);
  const label = mcpHarnessLabel(snapshot.harness);
  if (failed.length > 0) {
    const names = failed.map((row) => connectorDisplayName(row.name));
    const list = names.length <= 2 ? names.join(" and ") : `${names.length} servers`;
    return `${label} lost its credential for ${list} during this thread. Connect signs in again; restart the session to use it.`;
  }
  return `${label} started this session without a credential for ${
    snapshot.needsAuth.length === 1 ? "this server" : "these servers"
  }. Connect signs in with the harness's own login.`;
}

function outcomeText(outcome: McpConnectOutcome | undefined): {
  readonly text: string | null;
  readonly tone: "muted" | "error" | "info";
} {
  switch (outcome?.kind) {
    case "connected":
      return { text: outcome.message ?? "Signed in. Restart the session to use it.", tone: "info" };
    case "handed-off":
      return { text: outcome.message, tone: "info" };
    case "error":
      return { text: outcome.message, tone: "error" };
    default:
      return { text: null, tone: "muted" };
  }
}

function ServerRow({
  harness,
  row,
  outcome,
  onConnect,
}: {
  readonly harness: ExowattMcpServersHarness;
  readonly row: McpAuthServerRow;
  readonly outcome: McpConnectOutcome | undefined;
  readonly onConnect: (name: string) => void;
}) {
  const connecting = outcome?.kind === "connecting";
  const settled = outcome?.kind === "connected" || outcome?.kind === "handed-off";
  const { text, tone } = outcomeText(outcome);
  const detail = text ?? row.detail;
  return (
    <div
      className="flex min-w-0 items-center gap-2"
      data-mcp-auth-row={row.name}
      data-mcp-auth-status={settled ? "settled" : row.status}
    >
      <ExowattConnectorIcon name={row.name} className="size-6 rounded-[5px]" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className="truncate text-xs font-medium text-foreground">
            {connectorDisplayName(row.name)}
          </span>
          {row.failedInThread && !settled ? (
            <span className="shrink-0 text-[10px] uppercase tracking-wide text-warning">
              failed in thread
            </span>
          ) : null}
        </span>
        {detail ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  className={cn(
                    "truncate text-[11px]",
                    tone === "error"
                      ? "text-destructive"
                      : tone === "info"
                        ? "text-info-foreground"
                        : "text-muted-foreground",
                  )}
                >
                  {detail}
                </span>
              }
            />
            <TooltipPopup side="top" className="max-w-96 whitespace-pre-wrap">
              {detail}
            </TooltipPopup>
          </Tooltip>
        ) : null}
      </div>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="xs"
              variant={settled ? "ghost" : "outline"}
              disabled={connecting || settled}
              onClick={() => onConnect(row.name)}
            >
              {connecting ? <LoaderIcon className="size-3.5 animate-spin" /> : null}
              {connecting ? "Connecting…" : settled ? "Sent" : "Connect"}
            </Button>
          }
        />
        <TooltipPopup side="top">
          <code className="text-[11px]">{mcpLoginCommand(harness, row.name)}</code>
        </TooltipPopup>
      </Tooltip>
    </div>
  );
}

export function mcpAuthBannerItem(input: {
  readonly id: string;
  readonly snapshot: McpAuthSnapshot;
  readonly outcomes: ReadonlyMap<string, McpConnectOutcome>;
  readonly onConnect: (name: string) => void;
  readonly onOpenMcpSettings: () => void;
  readonly onRestartSession: (() => void) | null;
  readonly restarting: boolean;
  readonly onRecheck: () => void;
  readonly rechecking: boolean;
  readonly onDismiss: () => void;
}): ComposerBannerStackItem {
  const { snapshot } = input;
  const urgent = snapshot.needsAuth.some((row) => row.failedInThread);
  const anySettled = [...input.outcomes.values()].some(
    (outcome) => outcome.kind === "connected" || outcome.kind === "handed-off",
  );
  return {
    id: input.id,
    variant: urgent ? "warning" : "info",
    priority: urgent ? "urgent" : "notice",
    icon: <KeyRoundIcon />,
    title: mcpAuthBannerTitle(snapshot),
    description: mcpAuthBannerDescription(snapshot),
    dismissLabel: "Dismiss MCP sign-in notice",
    onDismiss: input.onDismiss,
    actions: (
      <>
        {anySettled && input.onRestartSession ? (
          <Button
            size="xs"
            variant="outline"
            disabled={input.restarting}
            onClick={input.onRestartSession}
          >
            {input.restarting ? (
              <LoaderIcon className="size-3.5 animate-spin" />
            ) : (
              <RotateCcwIcon className="size-3.5" />
            )}
            Restart session
          </Button>
        ) : null}
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="xs"
                variant="ghost"
                disabled={input.rechecking}
                onClick={input.onRecheck}
              >
                <RefreshCwIcon className={cn("size-3.5", input.rechecking && "animate-spin")} />
                Re-check
              </Button>
            }
          />
          <TooltipPopup side="top">
            Ask {mcpHarnessLabel(snapshot.harness)} again whether these servers have a credential (a
            login done elsewhere, or a token that refreshed).
          </TooltipPopup>
        </Tooltip>
        <Button size="xs" variant="ghost" onClick={input.onOpenMcpSettings}>
          <ExternalLinkIcon className="size-3.5" />
          MCP settings
        </Button>
      </>
    ),
    children: (
      <ComposerBanner.Scroll>
        <ComposerBanner.Body className="flex flex-col gap-2 pt-1 pb-1.5 pe-2">
          {snapshot.needsAuth.map((row) => (
            <ServerRow
              key={row.name}
              harness={snapshot.harness}
              row={row}
              outcome={input.outcomes.get(row.name)}
              onConnect={input.onConnect}
            />
          ))}
        </ComposerBanner.Body>
      </ComposerBanner.Scroll>
    ),
  };
}

/**
 * The banner item for the active thread, or null when no tool has failed on
 * auth in it (or the person dismissed this set of servers, in any thread).
 * Servers that are merely signed out at session start never produce a banner.
 * Connect outcomes are kept per thread and reset when the session reports a
 * new revision.
 */
export function useExowattMcpAuthBannerItem(input: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly activities: ReadonlyArray<OrchestrationThreadActivity>;
  readonly onOpenMcpSettings: () => void;
  readonly onRestartSession: (() => Promise<unknown> | void) | null;
}): ComposerBannerStackItem | null {
  const snapshot = useMemo(
    () => promptedMcpAuthSnapshot(deriveMcpAuthSnapshot(input.activities)),
    [input.activities],
  );
  const connectMcpServer = useAtomCommand(exowattHarnessConfigEnvironment.connectMcpServer, {
    reportFailure: false,
  });
  // Outcomes are stamped with the revision they belong to, so a new revision
  // (a new inventory, another server failing) starts with clean rows, and a
  // login that finishes after the thread moved on changes nothing visible.
  const [outcomeState, setOutcomeState] = useState<{
    readonly revisionKey: string | null;
    readonly outcomes: ReadonlyMap<string, McpConnectOutcome>;
  }>({ revisionKey: null, outcomes: EMPTY_OUTCOMES });
  useSyncExternalStore(
    subscribeDismissals,
    () => dismissVersion,
    () => dismissVersion,
  );
  const [restarting, setRestarting] = useState(false);
  const revisionKey =
    input.threadId && snapshot
      ? `${input.threadId}:${snapshot.harness}:${snapshot.revision}`
      : null;
  const outcomes =
    outcomeState.revisionKey === revisionKey ? outcomeState.outcomes : EMPTY_OUTCOMES;
  const setOutcome = useCallback(
    (forRevision: string, name: string, outcome: McpConnectOutcome) => {
      setOutcomeState((current) => {
        const base = current.revisionKey === forRevision ? current.outcomes : EMPTY_OUTCOMES;
        return { revisionKey: forRevision, outcomes: new Map(base).set(name, outcome) };
      });
    },
    [],
  );

  const { environmentId, threadId, onRestartSession } = input;
  const harness = snapshot?.harness ?? null;
  // The banner reflects what the session saw at start; a credential that arrived
  // since (a login in another thread or terminal, a refreshed token) never reaches
  // it. Re-check asks the harness now and marks rows that already have one, which
  // surfaces Restart session. The query only exists once asked for.
  const [recheckKey, setRecheckKey] = useState<string | null>(null);
  const statusQuery = useEnvironmentQuery(
    recheckKey !== null && recheckKey === revisionKey && environmentId !== null && harness !== null
      ? exowattHarnessConfigEnvironment.mcpStatus({
          environmentId,
          input: { harness, refresh: true },
        })
      : null,
  );
  const effectiveOutcomes = useMemo(() => {
    if (!snapshot || recheckKey !== revisionKey || !statusQuery.data?.available) return outcomes;
    const byName = new Map(statusQuery.data.servers.map((status) => [status.name, status]));
    const merged = new Map(outcomes);
    for (const row of snapshot.needsAuth) {
      const status = byName.get(row.name);
      if (status && !status.needsLogin && !status.configError && !merged.has(row.name)) {
        merged.set(row.name, {
          kind: "connected",
          message: "Signed in. Restart the session to use it.",
        });
      }
    }
    return merged;
  }, [outcomes, recheckKey, revisionKey, snapshot, statusQuery.data]);
  const recheck = useCallback(() => {
    if (revisionKey === null) return;
    if (recheckKey === revisionKey) statusQuery.refresh();
    else setRecheckKey(revisionKey);
  }, [recheckKey, revisionKey, statusQuery]);
  const connect = useCallback(
    (name: string) => {
      if (environmentId === null || harness === null || revisionKey === null) return;
      const startedFor = revisionKey;
      setOutcome(startedFor, name, { kind: "connecting" });
      void (async () => {
        const result = await connectMcpServer({ environmentId, input: { harness, name } });
        setOutcome(startedFor, name, describeMcpConnectResult(harness, result));
      })();
    },
    [connectMcpServer, environmentId, harness, revisionKey, setOutcome],
  );
  const restart = useMemo(
    () =>
      onRestartSession
        ? () => {
            setRestarting(true);
            void Promise.resolve(onRestartSession()).finally(() => setRestarting(false));
          }
        : null,
    [onRestartSession],
  );

  if (!snapshot || snapshot.needsAuth.length === 0 || revisionKey === null || threadId === null) {
    return null;
  }
  const dismissKey = mcpAuthDismissKey(snapshot);
  if (dismissedKeys.has(dismissKey)) return null;
  return mcpAuthBannerItem({
    id: `exowatt-mcp-auth:${revisionKey}`,
    snapshot,
    outcomes: effectiveOutcomes,
    onConnect: connect,
    onOpenMcpSettings: input.onOpenMcpSettings,
    onRestartSession: restart,
    restarting,
    onRecheck: recheck,
    rechecking: statusQuery.isPending,
    onDismiss: () => dismissMcpAuthKey(dismissKey),
  });
}
