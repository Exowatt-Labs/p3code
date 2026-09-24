/**
 * Connectors section of the Hub: the MCP servers this thread's harness can
 * reach, which of them need attention, and a switch for the ones the harness
 * lets P3 toggle.
 *
 * Folded by default. The only rows shown unasked are the ones whose tool
 * failed on auth in this thread — the agent ran into them, so the reader may
 * want to fix them now. A Claude harness typically carries dozens of claude.ai
 * connectors the person never authorized; those are "signed out" in the
 * summary line and behind the disclosure, not a wall of Log in buttons on
 * every new thread.
 *
 * Every write here is an existing command — `harnessMcp.toggle`, `.connect`,
 * `.add` — and the merge itself is `~/lib/hubConnectors`. Anything this panel
 * cannot finish in one click (pasting a token, editing a broken config) sends
 * the reader to Customize › MCP rather than growing a second copy of it.
 */
import type {
  EnvironmentId,
  ExowattHarnessId,
  ExowattHarnessMcpInventoryResult,
  OrchestrationThreadActivity,
} from "@t3tools/contracts";
import { EXOWATT_CONNECTOR_CATALOG } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  LoaderIcon,
  PlugIcon,
  PlusIcon,
} from "lucide-react";
import { useMemo, useState } from "react";

import { ExowattConnectorIcon } from "~/components/exowatt-customize/ExowattConnectorIcon";
import { connectorDisplayName } from "~/components/exowatt-customize/exowattConnectorIcon.logic";
import {
  buildConnectorAddInput,
  preferredServerOrigin,
} from "~/components/exowatt-customize/exowattConnectors.logic";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { deriveMcpAuthSnapshot, mcpLoginCommand } from "~/lib/exowattMcpAuth";
import {
  buildHubConnectors,
  hubConnectorsSummary,
  type HubConnectorRow,
  type HubMcpRuntimeStatus,
} from "~/lib/hubConnectors";
import { cn } from "~/lib/utils";
import { exowattHarnessConfigEnvironment } from "~/state/exowattHarnessConfig";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { HubSectionHeader } from "./HubPrimitives";

/** Above this many healthy rows the section collapses them behind a summary. */
const HEALTHY_ROWS_BEFORE_COLLAPSE = 5;
/**
 * Above this many attention rows, show the first few and fold the rest. A
 * Claude harness with 30 signed-out claude.ai connectors is a settings
 * problem, not something the Hub should scroll through on every thread.
 */
const ATTENTION_ROWS_BEFORE_COLLAPSE = 3;

const EMPTY_INVENTORY: ExowattHarnessMcpInventoryResult = { harnesses: [] };

const STATUS_TONE: Record<HubConnectorRow["status"], string> = {
  "needs-auth": "text-warning",
  failed: "text-destructive",
  "config-error": "text-destructive",
  pending: "text-muted-foreground",
  connected: "text-info-foreground",
  disabled: "text-muted-foreground",
  "not-added": "text-muted-foreground",
};

const STATUS_LABEL: Record<HubConnectorRow["status"], string> = {
  "needs-auth": "needs sign-in",
  failed: "unreachable",
  "config-error": "config error",
  pending: "connecting",
  connected: "connected",
  disabled: "disabled",
  "not-added": "not added",
};

/** `mcp login` only exists for the three harnesses P3 drives logins for. */
function loginCommandFor(row: HubConnectorRow): string {
  return row.harness === "phi" || row.harness === "codex" || row.harness === "claude"
    ? mcpLoginCommand(row.harness, row.name)
    : `Sign in to ${row.name}`;
}

function readClientOrigin(): string | null {
  return typeof window === "undefined" ? null : window.location.origin;
}

function ConnectorRow({
  row,
  busy,
  onToggle,
  onAction,
}: {
  row: HubConnectorRow;
  busy: boolean;
  onToggle: (row: HubConnectorRow, enabled: boolean) => void;
  onAction: (row: HubConnectorRow) => void;
}) {
  const actionLabel =
    row.action.kind === "login"
      ? "Log in"
      : row.action.kind === "reconnect"
        ? "Reconnect"
        : row.action.kind === "manage"
          ? "Fix"
          : row.action.kind === "add-token"
            ? "Add token"
            : row.action.kind === "add"
              ? "Add"
              : null;
  return (
    <div
      className={cn(
        "flex h-9 items-center gap-2 rounded-md px-1.5",
        row.status === "not-added" ? "opacity-60" : null,
      )}
      data-hub-connector={row.name}
      data-hub-connector-status={row.status}
    >
      <ExowattConnectorIcon name={row.name} url={row.url} className="size-4 shrink-0 rounded-sm" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-xs">{connectorDisplayName(row.name)}</span>
        <span className="flex min-w-0 items-center gap-1">
          <span
            className={cn("shrink-0 text-[.6rem] uppercase tracking-wide", STATUS_TONE[row.status])}
          >
            {row.failedInThread ? "failed in thread" : STATUS_LABEL[row.status]}
          </span>
          {row.detail ? (
            <span className="min-w-0 truncate text-[.65rem] text-muted-foreground/70">
              · {row.detail}
            </span>
          ) : null}
        </span>
      </span>
      {actionLabel ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                className="h-6 shrink-0 px-2 text-[.65rem]"
                disabled={busy}
                onClick={() => onAction(row)}
                size="sm"
                variant="outline"
              >
                {busy ? <LoaderIcon className="size-3 animate-spin" /> : null}
                {row.action.kind === "add" || row.action.kind === "add-token" ? (
                  <PlusIcon className="size-3" />
                ) : null}
                {actionLabel}
              </Button>
            }
          />
          <TooltipPopup side="top">
            {row.action.kind === "login" ? (
              <code className="text-[11px]">{loginCommandFor(row)}</code>
            ) : row.action.kind === "manage" ? (
              "Open Customize › MCP to fix the configuration"
            ) : row.action.kind === "add-token" ? (
              "Add this connector in Customize › MCP, where the token goes"
            ) : row.action.kind === "add" ? (
              `Add ${row.name} to ${row.harnessLabel}`
            ) : (
              "Ask the harness for this server's status again"
            )}
          </TooltipPopup>
        </Tooltip>
      ) : null}
      {row.canToggle ? (
        busy ? (
          <LoaderIcon className="mx-1 size-3.5 shrink-0 animate-spin text-muted-foreground" />
        ) : (
          <Switch
            aria-label={`${row.enabled ? "Disable" : "Enable"} ${row.name}`}
            checked={row.enabled ?? false}
            className="shrink-0"
            onCheckedChange={(enabled) => onToggle(row, enabled)}
          />
        )
      ) : null}
    </div>
  );
}

export function HubConnectors({
  environmentId,
  activities,
}: {
  environmentId: EnvironmentId | null;
  activities: readonly OrchestrationThreadActivity[];
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [healthyOpen, setHealthyOpen] = useState(false);
  const [attentionOpen, setAttentionOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const inventoryQuery = useEnvironmentQuery(
    environmentId === null
      ? null
      : exowattHarnessConfigEnvironment.mcpInventory({ environmentId, input: {} }),
  );
  // One status read per harness P3 can ask, same calls Customize › MCP makes.
  const phiStatus = useEnvironmentQuery(
    environmentId === null
      ? null
      : exowattHarnessConfigEnvironment.mcpStatus({ environmentId, input: { harness: "phi" } }),
  );
  const claudeStatus = useEnvironmentQuery(
    environmentId === null
      ? null
      : exowattHarnessConfigEnvironment.mcpStatus({ environmentId, input: { harness: "claude" } }),
  );
  const codexStatus = useEnvironmentQuery(
    environmentId === null
      ? null
      : exowattHarnessConfigEnvironment.mcpStatus({ environmentId, input: { harness: "codex" } }),
  );
  const toggleMcpServer = useAtomCommand(exowattHarnessConfigEnvironment.toggleMcpServer, {
    reportFailure: true,
  });
  const connectMcpServer = useAtomCommand(exowattHarnessConfigEnvironment.connectMcpServer, {
    reportFailure: true,
  });
  const addMcpServer = useAtomCommand(exowattHarnessConfigEnvironment.addMcpServer, {
    reportFailure: true,
  });

  const snapshot = useMemo(() => deriveMcpAuthSnapshot(activities), [activities]);
  const runtimeStatusesByHarness = useMemo(() => {
    const byHarness = new Map<ExowattHarnessId, ReadonlyMap<string, HubMcpRuntimeStatus>>();
    // The query result type is derived from the wire schema, so this reads the
    // fields the merge needs rather than naming the contract type.
    const collect = (
      harness: ExowattHarnessId,
      result: typeof phiStatus.data | typeof claudeStatus.data | typeof codexStatus.data,
    ) => {
      const statuses = new Map<string, HubMcpRuntimeStatus>();
      if (result?.available) {
        for (const status of result.servers) statuses.set(status.name, status);
      }
      byHarness.set(harness, statuses);
    };
    collect("phi", phiStatus.data);
    collect("claude", claudeStatus.data);
    collect("codex", codexStatus.data);
    return byHarness;
  }, [claudeStatus.data, codexStatus.data, phiStatus.data]);

  const serverOrigin = useMemo(
    () => preferredServerOrigin({ issuedOrigin: null, clientOrigin: readClientOrigin() }),
    [],
  );

  const model = useMemo(
    () =>
      buildHubConnectors({
        threadHarness: snapshot?.harness ?? null,
        threadServers: snapshot?.servers ?? [],
        inventories: (inventoryQuery.data ?? EMPTY_INVENTORY).harnesses,
        runtimeStatusesByHarness,
        runtimeSupportsEnablement: phiStatus.data?.available === true,
        catalog: EXOWATT_CONNECTOR_CATALOG,
        serverOrigin,
      }),
    [inventoryQuery.data, phiStatus.data, runtimeStatusesByHarness, serverOrigin, snapshot],
  );

  const openMcpSettings = () => void navigate({ to: "/customize/mcp" });

  const toggle = (row: HubConnectorRow, enabled: boolean) => {
    if (environmentId === null) return;
    setBusyId(row.id);
    void (async () => {
      await toggleMcpServer({
        environmentId,
        input: { harness: row.harness, name: row.name, enabled },
      });
      setBusyId(null);
      inventoryQuery.refresh();
      phiStatus.refresh();
    })();
  };

  const act = (row: HubConnectorRow) => {
    if (environmentId === null) return;
    const action = row.action;
    switch (action.kind) {
      case "login": {
        setBusyId(row.id);
        void (async () => {
          await connectMcpServer({
            environmentId,
            input: { harness: row.harness, name: row.name },
          });
          setBusyId(null);
          claudeStatus.refresh();
          codexStatus.refresh();
          phiStatus.refresh();
        })();
        return;
      }
      case "reconnect": {
        claudeStatus.refresh();
        codexStatus.refresh();
        phiStatus.refresh();
        return;
      }
      case "add": {
        const url = row.url;
        if (url === null) {
          openMcpSettings();
          return;
        }
        setBusyId(row.id);
        void (async () => {
          await addMcpServer({
            environmentId,
            input: buildConnectorAddInput({ entry: action.entry, harness: row.harness, url }),
          });
          setBusyId(null);
          inventoryQuery.refresh();
        })();
        return;
      }
      // A pasted token and a broken config both belong on the page that owns
      // those forms; this panel would only be a second, thinner copy.
      case "add-token":
      case "manage":
        openMcpSettings();
        return;
      case "none":
        return;
    }
  };

  if (model.rows.length === 0) return null;
  const urgent = model.urgent;
  // The rest of the attention list is what the session merely started signed
  // out of; it only appears once the section is opened.
  const rest = model.attention.filter((row) => !row.failedInThread);
  const collapseHealthy = model.healthyCount > HEALTHY_ROWS_BEFORE_COLLAPSE;
  const collapseAttention = rest.length > ATTENTION_ROWS_BEFORE_COLLAPSE + 1;
  const summary = hubConnectorsSummary(model);

  return (
    <section>
      <HubSectionHeader
        title="Connectors"
        icon={<PlugIcon />}
        description={
          urgent.length > 0
            ? "MCP servers the agent can call. The ones below failed in this thread; open the section for everything else."
            : "MCP servers the agent can call. Nothing failed in this thread; open the section to see the full list."
        }
        onToggle={() => setOpen((it) => !it)}
        open={open}
        action={
          <span className="flex items-center gap-1">
            {summary ? (
              <span
                className={cn(
                  "text-[.6rem] uppercase tracking-wide",
                  urgent.length > 0 ? "text-warning" : "text-muted-foreground",
                )}
              >
                {summary}
              </span>
            ) : null}
            <Button
              className="h-5 px-1.5 text-[.65rem] text-muted-foreground"
              onClick={openMcpSettings}
              size="sm"
              variant="ghost"
            >
              <ExternalLinkIcon className="size-3" />
              Manage
            </Button>
          </span>
        }
      />
      {urgent.map((row) => (
        <ConnectorRow
          key={row.id}
          busy={busyId === row.id}
          onAction={act}
          onToggle={toggle}
          row={row}
        />
      ))}
      {open ? (
        <>
          {(collapseAttention && !attentionOpen
            ? rest.slice(0, ATTENTION_ROWS_BEFORE_COLLAPSE)
            : rest
          ).map((row) => (
            <ConnectorRow
              key={row.id}
              busy={busyId === row.id}
              onAction={act}
              onToggle={toggle}
              row={row}
            />
          ))}
          {collapseAttention ? (
            <button
              className="flex h-6 w-full items-center gap-1 px-1.5 text-[.65rem] text-muted-foreground hover:text-foreground"
              onClick={() => setAttentionOpen((it) => !it)}
              type="button"
            >
              {attentionOpen ? (
                <ChevronDownIcon className="size-3" />
              ) : (
                <ChevronRightIcon className="size-3" />
              )}
              {attentionOpen
                ? "Show fewer"
                : `${rest.length - ATTENTION_ROWS_BEFORE_COLLAPSE} more signed out or broken`}
            </button>
          ) : null}
          {collapseHealthy ? (
            <button
              className="flex h-6 w-full items-center gap-1 px-1.5 text-[.65rem] text-muted-foreground hover:text-foreground"
              onClick={() => setHealthyOpen((it) => !it)}
              type="button"
            >
              {healthyOpen ? (
                <ChevronDownIcon className="size-3" />
              ) : (
                <ChevronRightIcon className="size-3" />
              )}
              {model.healthyCount} connected
            </button>
          ) : null}
          {!collapseHealthy || healthyOpen
            ? model.healthy.map((row) => (
                <ConnectorRow
                  key={row.id}
                  busy={busyId === row.id}
                  onAction={act}
                  onToggle={toggle}
                  row={row}
                />
              ))
            : null}
          {model.disabled.map((row) => (
            <ConnectorRow
              key={row.id}
              busy={busyId === row.id}
              onAction={act}
              onToggle={toggle}
              row={row}
            />
          ))}
          {model.available.map((row) => (
            <ConnectorRow
              key={row.id}
              busy={busyId === row.id}
              onAction={act}
              onToggle={toggle}
              row={row}
            />
          ))}
        </>
      ) : null}
    </section>
  );
}
