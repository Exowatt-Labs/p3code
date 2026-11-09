/**
 * "Sign in with <organization>": the welcome wizard's card and the Settings section. Both render
 * nothing unless the managed policy or the build names a sign-in server.
 */
import { ProviderInstanceId, type OrgSignInStatus } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { BuildingIcon, CheckCircle2Icon, ClockIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ensureLocalApi } from "../localApi";
import { cn } from "../lib/utils";
import { usePrimaryEnvironment } from "../state/environments";
import { orgSignInEnvironment } from "../state/orgSignIn";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { SettingsRow, SettingsSection } from "./settings/settingsLayout";
import { Button } from "./ui/button";
import { Spinner } from "./ui/spinner";

function failureText(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  if (typeof error === "object" && error !== null && "reason" in error) {
    const reason = (error as { readonly reason?: unknown }).reason;
    if (typeof reason === "string" && reason.length > 0) return reason;
  }
  return error instanceof Error && error.message.length > 0
    ? error.message
    : "Could not reach the sign-in server.";
}

const openInBrowser = (url: string) => {
  void ensureLocalApi()
    .shell.openExternal(url)
    .catch(() => undefined);
};

/** The status for the primary server plus the commands, or `null` when sign-in is off. */
function useOrgSignIn() {
  const environmentId = usePrimaryEnvironment()?.environmentId ?? null;
  const query = useEnvironmentQuery(
    environmentId === null ? null : orgSignInEnvironment.status({ environmentId, input: {} }),
  );
  const start = useAtomCommand(orgSignInEnvironment.start, { reportFailure: false });
  const cancel = useAtomCommand(orgSignInEnvironment.cancel, { reportFailure: false });
  const refresh = useAtomCommand(orgSignInEnvironment.refresh, { reportFailure: false });
  const signOut = useAtomCommand(orgSignInEnvironment.signOut, { reportFailure: false });
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const [commandError, setCommandError] = useState<string | null>(null);

  const status = query.data ?? null;
  const phase = status?.phase ?? null;
  const previousPhase = useRef(phase);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a sign-in that finishes in the background (browser approval, daily sync) must make the server re-probe Phi so the new key and models show up
  useEffect(() => {
    const before = previousPhase.current;
    previousPhase.current = phase;
    if (environmentId === null || before === phase) return;
    if (phase === "ready" || (before === "ready" && phase === "signed-out")) {
      void refreshProviders({
        environmentId,
        input: { instanceId: ProviderInstanceId.make("phi"), refreshModels: true },
      });
    }
  }, [environmentId, phase, refreshProviders]);

  if (environmentId === null || status === null || status.phase === "unavailable") return null;

  const run = async (
    command: typeof start,
    after?: (status: OrgSignInStatus) => void,
  ): Promise<void> => {
    setBusy(true);
    setCommandError(null);
    const result = await command({ environmentId, input: {} });
    setBusy(false);
    if (result._tag === "Failure") setCommandError(failureText(result.cause));
    if (result._tag === "Success") after?.(result.value);
  };

  return {
    status,
    busy,
    error: commandError ?? status.error,
    organization: status.organization ?? "your organization",
    signIn: () =>
      run(start, (next) => {
        if (next.verifyUrl) openInBrowser(next.verifyUrl);
      }),
    cancel: () => run(cancel),
    refresh: () => run(refresh),
    signOut: () => run(signOut),
  };
}

type OrgSignInView = NonNullable<ReturnType<typeof useOrgSignIn>>;

const PENDING_TITLE = "Your access is waiting for approval";

function WaitingForBrowser({ view }: { readonly view: OrgSignInView }) {
  const { status } = view;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Finish signing in with {view.organization} in your browser. Check that it shows this code:
      </p>
      <p
        className="font-mono text-2xl font-semibold tracking-widest text-foreground"
        aria-label="Sign-in code"
      >
        {status.userCode}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {status.verifyUrl ? (
          <Button size="sm" variant="outline" onClick={() => openInBrowser(status.verifyUrl!)}>
            <ExternalLinkIcon className="size-3.5" />
            Open the sign-in page again
          </Button>
        ) : null}
        <Button size="sm" variant="ghost-muted" disabled={view.busy} onClick={view.cancel}>
          Cancel
        </Button>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Spinner size="xs" tone="muted" />
          Waiting for you to approve…
        </span>
      </div>
    </div>
  );
}

function StatusBody({
  view,
  compact,
}: {
  readonly view: OrgSignInView;
  readonly compact: boolean;
}) {
  const { status } = view;
  switch (status.phase) {
    case "waiting":
      return <WaitingForBrowser view={view} />;
    case "setting-up":
      return (
        <div className="space-y-3">
          <p className="flex items-center gap-2 text-sm text-foreground">
            <Spinner size="sm" tone="muted" />
            {status.progress ?? "Setting up this computer…"}
          </p>
          {status.progress === null ? (
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={view.busy} onClick={view.refresh}>
                Try again
              </Button>
              <Button size="sm" variant="ghost-muted" disabled={view.busy} onClick={view.signOut}>
                Sign out
              </Button>
            </div>
          ) : null}
        </div>
      );
    case "pending-approval":
      return (
        <div className="space-y-3">
          <p className="flex items-center gap-2 text-sm font-medium text-foreground">
            <ClockIcon className="size-4 text-warning" />
            {PENDING_TITLE}
          </p>
          <p className="text-sm text-muted-foreground">
            {status.message && !status.message.startsWith(PENDING_TITLE)
              ? status.message
              : `${view.organization} has not approved model access for your account yet.`}{" "}
            Signed in as {status.person?.email}. P3 checks again every day, or check now.
          </p>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={view.busy} onClick={view.refresh}>
              {view.busy ? <Spinner size="xs" /> : null}
              Check again
            </Button>
            <Button size="sm" variant="ghost-muted" disabled={view.busy} onClick={view.signOut}>
              Sign out
            </Button>
          </div>
        </div>
      );
    case "ready":
      return (
        <div className="space-y-3">
          <p className="flex items-center gap-2 text-sm font-medium text-foreground">
            <CheckCircle2Icon className="size-4 text-success" />
            Signed in as {status.person?.displayName}
          </p>
          <p className="text-sm text-muted-foreground">
            {[status.person?.email, status.tier].filter(Boolean).join(" · ")}
          </p>
          <p className="text-sm text-muted-foreground">
            {status.modelCount
              ? `AI ready · ${status.modelCount} ${status.modelCount === 1 ? "model" : "models"}`
              : `Phi is set up with your ${view.organization} models, skills and tools.`}
          </p>
          {compact ? null : (
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={view.busy} onClick={view.refresh}>
                {view.busy ? <Spinner size="xs" /> : null}
                Sync now
              </Button>
              <Button size="sm" variant="ghost-muted" disabled={view.busy} onClick={view.signOut}>
                Sign out
              </Button>
            </div>
          )}
        </div>
      );
    default:
      return (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Sign in with your {view.organization} account to set up Phi with your models, skills and
            tools. No keys to copy.
          </p>
          <Button disabled={view.busy} onClick={view.signIn}>
            {view.busy ? <Spinner size="sm" /> : <BuildingIcon className="size-4" />}
            Sign in with {view.organization}
          </Button>
        </div>
      );
  }
}

function ErrorLine({ error }: { readonly error: string | null }) {
  return error ? (
    <p role="alert" className="mt-3 text-sm text-destructive-foreground">
      {error}
    </p>
  ) : null;
}

/** The welcome wizard's first card. */
export function OrgSignInCard({ className }: { readonly className?: string }) {
  const view = useOrgSignIn();
  if (view === null) return null;
  return (
    <div className={cn("rounded-lg border border-border bg-background p-4", className)}>
      <StatusBody view={view} compact />
      <ErrorLine error={view.error} />
    </div>
  );
}

/** Settings › Sharing & access. */
export function OrgSignInSettingsSection() {
  const view = useOrgSignIn();
  if (view === null) return null;
  return (
    <SettingsSection id="org-sign-in" title={view.organization}>
      <SettingsRow
        title={`Sign in with ${view.organization}`}
        description={
          view.status.lastSyncedAt
            ? `Last synced ${new Date(view.status.lastSyncedAt).toLocaleString()}.`
            : undefined
        }
      >
        <div className="pt-2">
          <StatusBody view={view} compact={false} />
          <ErrorLine error={view.error} />
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
