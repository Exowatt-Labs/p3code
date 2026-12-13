/**
 * "Sign in with <organization>": the welcome wizard's card and the Settings section (the sidebar's
 * P3 Cloud row uses the same hook). All render nothing unless the managed policy or the build
 * names a sign-in server.
 */
import { ProviderInstanceId, type OrgSignInStatus } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import {
  BuildingIcon,
  CheckCircle2Icon,
  CheckIcon,
  ClockIcon,
  CopyIcon,
  ExternalLinkIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { isElectron } from "../env";
import { readPrimaryEnvironmentTarget } from "../environments/primary/target";
import { namedClipboardTarget, useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { ensureLocalApi } from "../localApi";
import { cn, isMacPlatform } from "../lib/utils";
import { usePrimaryEnvironment } from "../state/environments";
import { orgSignInEnvironment } from "../state/orgSignIn";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { SettingsRow, SettingsSection } from "./settings/settingsLayout";
import { Button } from "./ui/button";
import { Spinner } from "./ui/spinner";
import { stackedThreadToast, toastManager } from "./ui/toast";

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

/** Node's fetch says "fetch failed" for DNS, refused and unreachable; the server's own timeout aborts. */
const UNREACHABLE =
  /aborted due to timeout|timed out|fetch failed|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN/i;

/** Only the desktop app on a Mac runs the server that macOS's Local Network prompt can block. */
const LOCAL_NETWORK_HINT = isElectron && isMacPlatform(navigator.platform);
const LOCAL_NETWORK_SETTINGS_URL =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork";
const SLOW_START_MS = 8_000;

export const openInBrowser = (url: string) => {
  void ensureLocalApi()
    .shell.openExternal(url)
    .catch(() => undefined);
};

/**
 * exowatt: the desktop app on its own server, so the browser it opens can reach that server's
 * loopback and sign-in finishes in one click. Anywhere else (a devbox, the web app) uses a code.
 */
function browserReachesServerLoopback(): boolean {
  if (!isElectron) return false;
  try {
    return readPrimaryEnvironmentTarget()?.source === "desktop-managed";
  } catch {
    return false;
  }
}

/** A failure to start signing in, and whether it means the server could not be reached. */
export interface OrgSignInFailure {
  readonly text: string;
  readonly unreachable: boolean;
}

/** The status for the primary server plus the commands, or `null` when sign-in is off. */
export function useOrgSignIn() {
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
  const [running, setRunning] = useState<"start" | "other" | null>(null);
  const [failure, setFailure] = useState<OrgSignInFailure | null>(null);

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

  /** Resolves to the failure, or `null` when the command succeeded. */
  const run = async (
    command: typeof refresh,
    after?: (status: OrgSignInStatus) => void,
  ): Promise<OrgSignInFailure | null> => {
    setRunning("other");
    setFailure(null);
    const result = await command({ environmentId, input: {} });
    setRunning(null);
    if (result._tag === "Success") {
      after?.(result.value);
      return null;
    }
    const next = { text: failureText(result.cause), unreachable: false };
    setFailure(next);
    return next;
  };
  /** Start signing in and open the browser at the sign-in page the server returns. */
  const begin = async (loopback: boolean): Promise<OrgSignInFailure | null> => {
    setRunning("start");
    setFailure(null);
    const result = await start({ environmentId, input: { loopback } });
    setRunning(null);
    if (result._tag === "Success") {
      if (result.value.verifyUrl) openInBrowser(result.value.verifyUrl);
      return null;
    }
    const text = failureText(result.cause);
    const next = { text, unreachable: UNREACHABLE.test(text) };
    setFailure(next);
    return next;
  };
  const loopback = browserReachesServerLoopback();

  return {
    status,
    busy: running !== null,
    starting: running === "start",
    /** Starting sign-in could not reach the server; the signed-out body explains it instead. */
    unreachable: failure?.unreachable === true,
    error: failure === null ? status.error : failure.unreachable ? null : failure.text,
    organization: status.organization ?? "your organization",
    /** Sign-in can finish in one click here, so a code is the fallback to offer. */
    oneClick: loopback,
    signIn: () => begin(loopback),
    /** The device code instead of the one-click browser sign-in. */
    useCode: () => begin(false),
    cancel: () => run(cancel),
    refresh: () => run(refresh),
    signOut: () => run(signOut),
  };
}

/**
 * exowatt: fetch the P3 Cloud setup again (policy, models, default model, tools) when signed in,
 * for "Check for updates". Only a failure shows. A new policy re-probes Phi on the server.
 */
export function useRefreshOrgSetup(): () => void {
  const environmentId = usePrimaryEnvironment()?.environmentId ?? null;
  const query = useEnvironmentQuery(
    environmentId === null ? null : orgSignInEnvironment.status({ environmentId, input: {} }),
  );
  const refresh = useAtomCommand(orgSignInEnvironment.refresh, { reportFailure: false });
  const phase = query.data?.phase;
  return () => {
    if (environmentId === null || (phase !== "ready" && phase !== "pending-approval")) return;
    void refresh({ environmentId, input: {} }).then((result) => {
      // The server finishes a failed sync with its reason as the status's error.
      const reason = result._tag === "Success" ? result.value.error : failureText(result.cause);
      if (reason === null) return;
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not refresh your P3 Cloud setup",
          description: reason,
        }),
      );
    });
  };
}

type OrgSignInView = NonNullable<ReturnType<typeof useOrgSignIn>>;

const PENDING_TITLE = "Your access is waiting for approval";

const localNetworkAdvice =
  "If macOS asks whether P3 Code can find devices on your local network, choose Allow, or turn P3 Code on in Local Network settings.";

function LocalNetworkSettingsButton() {
  return LOCAL_NETWORK_HINT ? (
    <Button
      size="sm"
      variant="ghost-muted"
      onClick={() => openInBrowser(LOCAL_NETWORK_SETTINGS_URL)}
    >
      <ExternalLinkIcon className="size-3.5" />
      Open Local Network settings
    </Button>
  ) : null;
}

/** Whether the start request mounted with the caller has run for a while; mounting starts the clock. */
export function useSlowStart(): boolean {
  const [slow, setSlow] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a wall-clock delay: the hint appears only when the start request is still running after a few seconds
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), SLOW_START_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return slow;
}

export const slowStartMessage = (organization: string) =>
  `P3 is still trying to reach ${organization}'s sign-in server.${
    LOCAL_NETWORK_HINT ? ` ${localNetworkAdvice}` : ""
  }`;

/** Shown only once the start request has run for a while. */
function SlowStartHint({ organization }: { readonly organization: string }) {
  const slow = useSlowStart();
  if (!slow) return null;
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">{slowStartMessage(organization)}</p>
      <LocalNetworkSettingsButton />
    </div>
  );
}

function SignInLink({ url }: { readonly url: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: namedClipboardTarget("sign-in link"),
  });
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-muted-foreground">
        Browser didn&apos;t open? Open or copy this link:
      </p>
      <div className="flex items-start gap-2">
        <a
          href={url}
          onClick={(event) => {
            event.preventDefault();
            openInBrowser(url);
          }}
          className="min-w-0 flex-1 break-all py-1 font-mono text-xs text-foreground underline-offset-4 hover:underline"
        >
          {url}
        </a>
        <Button size="xs" variant="outline" onClick={() => copyToClipboard(url)}>
          {isCopied ? <CheckIcon /> : <CopyIcon />}
          {isCopied ? "Copied" : "Copy link"}
        </Button>
      </div>
    </div>
  );
}

/** exowatt: the one-click flow: the browser comes straight back, so there is no code to check. */
function WaitingForBrowserSignIn({ view }: { readonly view: OrgSignInView }) {
  const { status } = view;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Finish signing in with {view.organization} in your browser. P3 Code continues on its own.
      </p>
      {status.verifyUrl ? <SignInLink url={status.verifyUrl} /> : null}
      <div className="flex flex-wrap items-center gap-2">
        {status.verifyUrl ? (
          <Button size="sm" variant="outline" onClick={() => openInBrowser(status.verifyUrl!)}>
            <ExternalLinkIcon className="size-3.5" />
            Open the sign-in page again
          </Button>
        ) : null}
        <Button size="sm" variant="ghost-muted" disabled={view.busy} onClick={view.useCode}>
          Use a code instead
        </Button>
        <Button size="sm" variant="ghost-muted" disabled={view.busy} onClick={view.cancel}>
          Cancel
        </Button>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Spinner size="xs" tone="muted" />
          Waiting for your browser…
        </span>
      </div>
    </div>
  );
}

function WaitingForBrowser({ view }: { readonly view: OrgSignInView }) {
  const { status } = view;
  if (status.flow === "browser") return <WaitingForBrowserSignIn view={view} />;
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
      {status.verifyUrl ? <SignInLink url={status.verifyUrl} /> : null}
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
      if (view.unreachable && !view.busy) {
        return (
          <div className="space-y-3">
            <p role="alert" className="text-sm text-foreground">
              P3 couldn&apos;t reach {view.organization}&apos;s sign-in server.
            </p>
            <p className="text-sm text-muted-foreground">
              {LOCAL_NETWORK_HINT
                ? `${localNetworkAdvice} Then try again.`
                : "Check your connection, then try again."}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={view.signIn}>
                Try again
              </Button>
              <LocalNetworkSettingsButton />
            </div>
          </div>
        );
      }
      return (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Sign in with your {view.organization} account to set up Phi with your models, skills and
            tools. No keys to copy.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button disabled={view.busy} onClick={view.signIn}>
              {view.busy ? <Spinner size="sm" /> : <BuildingIcon className="size-4" />}
              Sign in with {view.organization}
            </Button>
            {view.oneClick && view.error !== null ? (
              <Button variant="ghost-muted" disabled={view.busy} onClick={view.useCode}>
                Use a code instead
              </Button>
            ) : null}
          </div>
          {view.starting ? <SlowStartHint organization={view.organization} /> : null}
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
