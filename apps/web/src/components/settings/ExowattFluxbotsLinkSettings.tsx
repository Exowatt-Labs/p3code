/**
 * Settings › Sharing & access › FluxBots, the local link rows: let the owner's own bots start
 * threads on this server through the FluxBots link `p3`. The token is the one saved above in the
 * same card (`ExowattFluxbotsSettings.tsx`); these rows only switch the link and its grants.
 */
import type {
  EnvironmentId,
  ExowattFluxbotsLinkAccess,
  ExowattFluxbotsLinkBot,
  ExowattFluxbotsLinkStatus,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { useEffect, useState } from "react";

import { exowattFluxbotsLinkEnvironment } from "../../state/exowattFluxbotsLink";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";

function describeCommandFailure(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  if (typeof error === "object" && error !== null && "reason" in error) {
    const reason = (error as { readonly reason?: unknown }).reason;
    if (typeof reason === "string" && reason.length > 0) return reason;
  }
  return error instanceof Error && error.message.length > 0
    ? error.message
    : "The server refused the change.";
}

function fluxbotsLinkStatusText(status: ExowattFluxbotsLinkStatus): string {
  switch (status.state) {
    case "disabled":
      return "Off.";
    case "no_token":
      return "Save a FluxBots token above to connect.";
    case "connecting":
      return "Connecting…";
    case "connected":
      return `Connected as link ${status.linkName}.`;
    case "offline":
      return status.lastError ?? "Offline, retrying.";
    case "token_rejected":
      return "FluxBots did not accept the token. Save a new one above.";
    case "superseded":
      return "Another P3 server took the p3 link. Switch off and on to take it back.";
    case "revoked":
      return "The link was revoked. Switch off and on to link again.";
  }
}

const ACCESS_LABELS: Record<ExowattFluxbotsLinkAccess, string> = {
  start: "Can start threads",
  reply: "Can reply to threads it's in",
  full: "Full access: read, search and message any thread",
};

const ACCESS_SHORT_LABELS: Record<ExowattFluxbotsLinkAccess, string> = {
  start: "Can start threads",
  reply: "Can reply in its threads",
  full: "Full access",
};

const isAccess = (value: unknown): value is ExowattFluxbotsLinkAccess =>
  value === "start" || value === "reply" || value === "full";

function BotsRow({
  environmentId,
  status,
}: {
  readonly environmentId: EnvironmentId;
  readonly status: ExowattFluxbotsLinkStatus;
}) {
  const loadBots = useAtomCommand(exowattFluxbotsLinkEnvironment.bots, { reportFailure: false });
  const setGrant = useAtomCommand(exowattFluxbotsLinkEnvironment.setGrant, {
    reportFailure: false,
  });
  const setAccess = useAtomCommand(exowattFluxbotsLinkEnvironment.setAccess, {
    reportFailure: false,
  });
  const [bots, setBots] = useState<ReadonlyArray<ExowattFluxbotsLinkBot> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const connected = status.state === "connected";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch the owner's bots from FluxBots (through the server) whenever the link (re)connects.
  useEffect(() => {
    if (!connected) return;
    let cancelled = false;
    void loadBots({ environmentId, input: {} }).then((result) => {
      if (cancelled) return;
      if (result._tag === "Success") {
        setBots(result.value.bots);
        setError(null);
      } else if (result._tag === "Failure") {
        setError(describeCommandFailure(result.cause));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [connected, environmentId, loadBots]);

  const granted = new Set(
    status.grants.filter((grant) => grant.enabled).map((grant) => grant.botId),
  );
  const toggle = async (botId: string, next: boolean) => {
    setBusy(botId);
    const result = await setGrant({ environmentId, input: { botId, granted: next } });
    setBusy(null);
    setError(result._tag === "Failure" ? describeCommandFailure(result.cause) : null);
  };
  const changeAccess = async (botId: string, access: ExowattFluxbotsLinkAccess) => {
    setBusy(botId);
    const result = await setAccess({ environmentId, input: { botId, access } });
    setBusy(null);
    setError(result._tag === "Failure" ? describeCommandFailure(result.cause) : null);
  };

  return (
    <SettingsRow
      {...searchableSetting("fluxbots-bots")}
      description="Only your own bots can be granted; bots act only on your own requests. Full access lets a bot read and message all your P3 threads."
      status={
        error ? (
          <span className="text-destructive-foreground">{error}</span>
        ) : !connected ? (
          "Connect the link to choose bots."
        ) : bots === null ? (
          "Loading your bots…"
        ) : bots.length === 0 ? (
          "You have no FluxBots yet."
        ) : undefined
      }
    >
      {connected && bots !== null && bots.length > 0 ? (
        <ul className="flex flex-col gap-2 px-3 pb-3 sm:px-4">
          {bots.map((bot) => {
            const access = status.botAccess[bot.id] ?? "start";
            return (
              <li key={bot.id} className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 truncate">
                  {bot.name} <span className="text-muted-foreground">@{bot.handle}</span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  {granted.has(bot.id) ? (
                    <Select
                      value={access}
                      onValueChange={(value) => {
                        if (isAccess(value)) void changeAccess(bot.id, value);
                      }}
                      disabled={busy !== null}
                    >
                      <SelectTrigger
                        size="sm"
                        className="w-48"
                        aria-label={`What ${bot.name} may do here`}
                      >
                        <SelectValue>{ACCESS_SHORT_LABELS[access]}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="end" alignItemWithTrigger={false}>
                        {(["start", "reply", "full"] as const).map((level) => (
                          <SelectItem hideIndicator key={level} value={level}>
                            {ACCESS_LABELS[level]}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  ) : null}
                  <Switch
                    checked={granted.has(bot.id)}
                    disabled={busy !== null}
                    aria-label={`Let ${bot.name} start threads here`}
                    onCheckedChange={(checked) => void toggle(bot.id, Boolean(checked))}
                  />
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </SettingsRow>
  );
}

/** The link switch, its status and the bot grants; rendered inside the FluxBots card. */
export function ExowattFluxbotsLinkRows({
  environmentId,
}: {
  readonly environmentId: EnvironmentId | null;
}) {
  const query = useEnvironmentQuery(
    environmentId === null
      ? null
      : exowattFluxbotsLinkEnvironment.status({ environmentId, input: {} }),
  );
  const status = query.data;
  const configure = useAtomCommand(exowattFluxbotsLinkEnvironment.configure, {
    reportFailure: false,
  });
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  // A server that predates the link: say nothing, the token rows above still work.
  if (query.error !== null) return null;

  const toggle = async (enabled: boolean) => {
    if (environmentId === null) return;
    setSaving(true);
    setFormError(null);
    const result = await configure({ environmentId, input: { enabled } });
    setSaving(false);
    if (result._tag === "Failure") setFormError(describeCommandFailure(result.cause));
  };

  return (
    <>
      <SettingsRow
        {...searchableSetting("fluxbots-link")}
        description="Let your own FluxBots start threads here (link p3) with each project's normal model and runtime mode; choose per bot whether it may also reply or have full access. Uses the token above."
        status={
          formError ? (
            <span className="text-destructive-foreground">{formError}</span>
          ) : status ? (
            fluxbotsLinkStatusText(status)
          ) : (
            "Waiting for the server…"
          )
        }
        control={
          <Switch
            checked={status?.enabled ?? false}
            disabled={environmentId === null || saving || !status}
            aria-label="Let my FluxBots start threads here"
            onCheckedChange={(checked) => void toggle(Boolean(checked))}
          />
        }
      />
      {environmentId !== null && status ? (
        <BotsRow environmentId={environmentId} status={status} />
      ) : null}
    </>
  );
}
