/**
 * Settings › Sharing & access › FluxBots: the personal token, a Test button, the "Show Bots in
 * the sidebar" switch and the local link rows (`ExowattFluxbotsLinkSettings.tsx`), which use
 * the same token. The token is write-only here: it goes to the server's secret store, and the
 * status only says whether one is set.
 */
import { EXOWATT_LIGHTSPEED_DEFAULT_URL, type ExowattFluxbotsStatus } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { LoaderIcon } from "lucide-react";
import { useState } from "react";

import { useExowattFluxbotsStatus } from "../../hooks/useExowattFluxbots";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { exowattFluxbotsEnvironment } from "../../state/exowattFluxbots";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { ExowattBotPinMenu } from "../exowatt/ExowattSidebarBots";
import { ExowattFluxbotsLinkRows } from "./ExowattFluxbotsLinkSettings";
import { SettingsRow, SettingsSection } from "./settingsLayout";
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

function tokenStatusText(status: ExowattFluxbotsStatus): string {
  switch (status.tokenSource) {
    case "none":
      return "Not connected.";
    case "environment":
      return "Set by P3_FLUXBOTS_TOKEN on the server; change it there.";
    case "settings":
      return "Stored on this server.";
  }
}

type TestOutcome =
  | { readonly kind: "ok"; readonly botCount: number }
  | { readonly kind: "failed"; readonly error: string };

export function ExowattFluxbotsSettingsSection() {
  const { environmentId, status, error: statusError, refresh } = useExowattFluxbotsStatus();
  const sidebarOn = useClientSettings((settings) => settings["exowatt.fluxbotsSidebar"]);
  const pins = useClientSettings((settings) => settings["exowatt.fluxbotsPinnedBots"]);
  const configure = useAtomCommand(exowattFluxbotsEnvironment.configure, { reportFailure: false });
  const test = useAtomCommand(exowattFluxbotsEnvironment.test, { reportFailure: false });

  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<TestOutcome | null>(null);

  // No server, or one that predates this integration: read-only.
  const disabled = environmentId === null || statusError !== null;
  const managedByEnvironment = status?.tokenSource === "environment";
  const canSave = !disabled && !saving && !managedByEnvironment && draft.trim().length > 0;
  const lightspeedConnectUrl = `${status?.lightspeedUrl ?? EXOWATT_LIGHTSPEED_DEFAULT_URL}/agents`;

  const runTest = async () => {
    if (environmentId === null) return;
    setTesting(true);
    const result = await test({ environmentId, input: {} });
    setTesting(false);
    refresh();
    if (result._tag === "Success") {
      setOutcome(
        result.value.ok
          ? { kind: "ok", botCount: result.value.botCount ?? 0 }
          : { kind: "failed", error: result.value.error ?? "The test failed." },
      );
    } else if (result._tag === "Failure") {
      setOutcome({ kind: "failed", error: describeCommandFailure(result.cause) });
    }
  };

  const saveToken = async (token: string | null) => {
    if (environmentId === null) return;
    setSaving(true);
    setFormError(null);
    setOutcome(null);
    const result = await configure({ environmentId, input: { token } });
    setSaving(false);
    refresh();
    if (result._tag === "Failure") {
      setFormError(describeCommandFailure(result.cause));
      return;
    }
    if (token !== null) await runTest();
  };

  const submit = () => {
    if (!canSave) return;
    const token = draft.trim();
    setDraft("");
    void saveToken(token);
  };

  const testStatus = testing
    ? "Asking FluxBots…"
    : outcome?.kind === "ok"
      ? `Connected. This token sees ${outcome.botCount} ${outcome.botCount === 1 ? "bot" : "bots"}.`
      : outcome?.kind === "failed"
        ? outcome.error
        : (status?.lastError ?? null);
  const testFailed = outcome?.kind === "failed" || (!outcome && Boolean(status?.lastError));

  return (
    <SettingsSection id="fluxbots" title="FluxBots">
      {statusError !== null ? (
        <p className="px-3 text-sm leading-normal text-muted-foreground/80 sm:px-4">
          This server does not have the FluxBots integration yet. Update it to connect.
        </p>
      ) : null}
      <SettingsRow
        {...searchableSetting("fluxbots-token")}
        description={
          <>
            Your personal FluxBots token (starts with fxb_). Mint one in{" "}
            <a
              href={lightspeedConnectUrl}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2"
            >
              Lightspeed › Agents › Connect
            </a>
            . It is kept in this server&apos;s secret store and never sent back to the app.
          </>
        }
        status={
          <span className={formError ? "text-destructive-foreground" : undefined}>
            {formError ?? (status ? tokenStatusText(status) : "Waiting for the server…")}
          </span>
        }
        control={
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <Input
              type="password"
              autoComplete="off"
              spellCheck={false}
              size="sm"
              font="mono"
              className="w-full sm:w-56"
              aria-label="FluxBots token"
              placeholder={
                managedByEnvironment
                  ? "Managed by P3_FLUXBOTS_TOKEN"
                  : status?.configured
                    ? "Replace token…"
                    : "fxb_…"
              }
              disabled={disabled || saving || managedByEnvironment}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  submit();
                }
              }}
            />
            <Button size="sm" variant="outline" disabled={!canSave} onClick={submit}>
              {saving ? <LoaderIcon className="size-3.5 animate-spin" /> : null}
              Save
            </Button>
            {status?.tokenSource === "settings" ? (
              <Button
                size="sm"
                variant="ghost-muted"
                disabled={disabled || saving || testing}
                onClick={() => void saveToken(null)}
                aria-label="Clear the stored FluxBots token"
              >
                Clear
              </Button>
            ) : null}
          </div>
        }
      />
      <SettingsRow
        {...searchableSetting("fluxbots-connection")}
        description="Check the token and count the bots it can see."
        status={
          testStatus ? (
            <span className={testFailed ? "text-destructive-foreground" : undefined}>
              {testStatus}
            </span>
          ) : undefined
        }
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || saving || testing || !status?.configured}
            onClick={() => void runTest()}
          >
            {testing ? <LoaderIcon className="size-3.5 animate-spin" /> : null}
            Test
          </Button>
        }
      />
      <SettingsRow
        {...searchableSetting("fluxbots-sidebar")}
        description="Pin up to two bots above your threads and chat with them here. Answer approvals and change bot settings in Lightspeed. This device only."
        control={
          <Switch
            aria-label="Show Bots in the sidebar"
            checked={sidebarOn}
            onCheckedChange={(checked) =>
              updateClientSettings({ "exowatt.fluxbotsSidebar": Boolean(checked) })
            }
          />
        }
      />
      {environmentId !== null && status?.configured && sidebarOn ? (
        <SettingsRow
          {...searchableSetting("fluxbots-pins")}
          description="The bots shown in the sidebar. With none pinned the sidebar shows no Bots group."
          control={
            <ExowattBotPinMenu
              environmentId={environmentId}
              trigger={<Button size="sm" variant="outline" />}
            >
              {pins.length === 0 ? "Pin bots…" : `${pins.length} pinned`}
            </ExowattBotPinMenu>
          }
        />
      ) : null}
      {statusError === null ? <ExowattFluxbotsLinkRows environmentId={environmentId} /> : null}
    </SettingsSection>
  );
}
