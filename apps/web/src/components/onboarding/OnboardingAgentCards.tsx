/**
 * exowatt: the welcome wizard's Phi card (the default agent, always first) and the Claude sign-in
 * check, which sends Claude one real prompt because its status probe reads an expired login as
 * signed in.
 */
import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  ProviderDriverKind,
  type EnvironmentId,
  type ProviderAuthState,
  type ProviderAuthVerification,
  type ServerProvider,
} from "@t3tools/contracts";
import { ArrowLeftIcon, CheckIcon, ExternalLinkIcon, TerminalIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { ensureLocalApi } from "../../localApi";
import {
  type ClaudeSignInCheck as ClaudeSignInCheckResult,
  getOnboardingPhiState,
  resolveClaudeSignInView,
} from "../../onboarding/providerReadiness.logic";
import { orgSignInEnvironment } from "../../state/orgSignIn";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { getProviderSummary } from "../settings/providerStatus";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";

const PHI = ProviderDriverKind.make("phi");
const CLAUDE = ProviderDriverKind.make("claudeAgent");

function AgentRow({
  icon,
  name,
  tag,
  detail,
  trailing,
  children,
  busy = false,
}: {
  readonly icon: ReactNode;
  readonly name: string;
  readonly tag?: ReactNode;
  readonly detail: ReactNode;
  readonly trailing?: ReactNode;
  readonly children?: ReactNode;
  readonly busy?: boolean;
}) {
  return (
    <div
      className="rounded-lg border border-border bg-background px-4 py-4"
      aria-busy={busy || undefined}
    >
      <div className="flex items-center gap-3">
        {icon}
        <div className="min-w-0 flex-1">
          <span className="flex items-center gap-2 text-sm font-medium text-foreground">
            {name}
            {tag}
          </span>
          <div
            role="status"
            className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs leading-relaxed break-words text-muted-foreground"
          >
            {detail}
          </div>
        </div>
        {trailing ? <div className="shrink-0">{trailing}</div> : null}
      </div>
      {children}
    </div>
  );
}

function ReadyMark() {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success-foreground">
      <CheckIcon className="size-3.5" />
      Ready
    </span>
  );
}

function Pending({ children }: { readonly children: ReactNode }) {
  return (
    <>
      <Spinner size="xs" tone="muted" className="shrink-0" />
      <span>{children}</span>
    </>
  );
}

function failureText(result: AtomCommandResult<unknown, unknown>, fallback: string): string {
  if (result._tag === "Success") return fallback;
  const failure = squashAtomCommandFailure(result);
  return failure instanceof Error && failure.message.trim() ? failure.message : fallback;
}

/** Phi is the default agent; it is ready once the organization's models are on this computer. */
export function PhiAgentCard({
  environmentId,
  provider,
  hasOrgSignIn,
  onConnect,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider | undefined;
  /** This computer is the one the Connect step's org sign-in sets up. */
  readonly hasOrgSignIn: boolean;
  readonly onConnect: () => void;
}) {
  const org = useEnvironmentQuery(
    hasOrgSignIn ? orgSignInEnvironment.status({ environmentId, input: {} }) : null,
  ).data;
  const orgPhase = org && org.phase !== "unavailable" ? org.phase : null;
  const organization = org?.organization ?? "your organization";
  const state = getOnboardingPhiState(provider, orgPhase);
  const displayName = provider?.displayName?.trim() || "Phi";
  const summary = getProviderSummary(provider);
  const connect = (
    <Button size="xs" variant="outline" onClick={onConnect}>
      <ArrowLeftIcon className="size-3.5" />
      Back to Connect
    </Button>
  );

  return (
    <AgentRow
      icon={
        <ProviderInstanceIcon driverKind={PHI} displayName={displayName} iconClassName="size-5" />
      }
      name={displayName}
      tag={
        <Badge variant="secondary" size="sm">
          Default
        </Badge>
      }
      busy={state.kind === "checking" || state.kind === "settingUp"}
      detail={
        state.kind === "ready" ? (
          `Ready to code with ${state.modelCount} ${state.modelCount === 1 ? "model" : "models"}.`
        ) : state.kind === "checking" ? (
          <Pending>Loading your models…</Pending>
        ) : state.kind === "settingUp" ? (
          <Pending>Finishing setup with {organization}…</Pending>
        ) : state.kind === "pending" ? (
          `Waiting for ${organization} to approve your model access.`
        ) : state.kind === "connect" ? (
          `Sign in with ${organization} on the Connect step to set up Phi.`
        ) : (
          [summary.headline, summary.detail].filter(Boolean).join(" · ")
        )
      }
      trailing={
        state.kind === "ready" ? (
          <ReadyMark />
        ) : state.kind === "connect" || state.kind === "pending" ? (
          connect
        ) : null
      }
    />
  );
}

type SignInFlow =
  | { readonly phase: "idle" }
  | { readonly phase: "starting" }
  | {
      readonly phase: "code";
      readonly flowId: string;
      readonly interactionId: string;
      readonly url: string;
    }
  | { readonly phase: "sending"; readonly flowId: string };

const SIGN_IN_FAILED = "Claude sign-in did not start. Try again.";

function checkFromResult(
  result: AtomCommandResult<ProviderAuthVerification, unknown>,
): ClaudeSignInCheckResult {
  return result._tag === "Success"
    ? result.value
    : {
        status: "unknown",
        message: failureText(result, "P3 could not check your Claude sign-in."),
      };
}

/** The waiting sign-in in `state`, if it is one this card can finish. */
function codeStep(state: ProviderAuthState) {
  const interaction = state.interaction;
  return state.phase === "waiting" &&
    state.flowId !== null &&
    state.authorizationUrl !== null &&
    interaction?.type === "credentials"
    ? { flowId: state.flowId, interactionId: interaction.id, url: state.authorizationUrl }
    : null;
}

/**
 * Claude in the Agents step: checks the sign-in on mount, and signs in through `claude auth login`
 * (Claude's page shows a code to paste back) without leaving the wizard.
 */
export function ClaudeSignInCheck({
  environmentId,
  provider,
  recheckToken,
  terminalAvailable,
  onOpenTerminal,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  /** Changes when a sign-in finished outside this card (the terminal), to check again. */
  readonly recheckToken: number;
  readonly terminalAvailable: boolean;
  readonly onOpenTerminal: () => void;
}) {
  const instanceId = provider.instanceId;
  const commandOptions = { reportFailure: false } as const;
  const verify = useAtomCommand(serverEnvironment.verifyProviderAuth, commandOptions);
  const start = useAtomCommand(serverEnvironment.startProviderAuth, commandOptions);
  const respond = useAtomCommand(serverEnvironment.respondProviderAuth, commandOptions);
  const cancel = useAtomCommand(serverEnvironment.cancelProviderAuth, commandOptions);
  const [check, setCheck] = useState<ClaudeSignInCheckResult>({ status: "checking" });
  const [flow, setFlow] = useState<SignInFlow>({ phase: "idle" });
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const checkGeneration = useRef(0);
  const activeFlowId = useRef<string | null>(null);
  const displayName = provider.displayName?.trim() || "Claude";

  const runCheck = async () => {
    const generation = ++checkGeneration.current;
    setCheck({ status: "checking" });
    const result = await verify({ environmentId, input: { instanceId } });
    if (generation === checkGeneration.current && !isAtomCommandInterrupted(result)) {
      setCheck(checkFromResult(result));
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- each mount, instance or finished terminal sign-in sends Claude one real prompt; its probe cannot see an expired login
  useEffect(() => {
    const generation = ++checkGeneration.current;
    // oxlint-disable-next-line react/set-state-in-effect -- A new check shows as checking until Claude answers.
    setCheck({ status: "checking" });
    void verify({ environmentId, input: { instanceId } }).then((result) => {
      if (generation === checkGeneration.current && !isAtomCommandInterrupted(result)) {
        setCheck(checkFromResult(result));
      }
    });
  }, [
    environmentId,
    instanceId,
    verify,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A sign-in finished in the terminal bumps the token to check again.
    recheckToken,
  ]);

  // A sign-in left open when the wizard moves on would keep `claude auth login` waiting.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels this card's unfinished sign-in on unmount
  useEffect(
    () => () => {
      const flowId = activeFlowId.current;
      if (flowId !== null) void cancel({ environmentId, input: { instanceId, flowId } });
    },
    [cancel, environmentId, instanceId],
  );

  const openSignInPage = (url: string, reserved: Window | null) => {
    if (reserved) {
      reserved.location.href = url;
      return;
    }
    void ensureLocalApi()
      .shell.openExternal(url)
      .catch(() => setError("Could not open the Claude page. Use Open the Claude page below."));
  };

  const signIn = async () => {
    setError(null);
    // Reserve the tab during the click; browsers block a tab opened after the server answers.
    const reserved = window.desktopBridge ? null : window.open("", "_blank");
    if (reserved) reserved.opener = null;
    setFlow({ phase: "starting" });
    const result = await start({ environmentId, input: { instanceId } });
    const step = result._tag === "Success" ? codeStep(result.value) : null;
    if (step === null) {
      reserved?.close();
      activeFlowId.current = null;
      setFlow({ phase: "idle" });
      if (!isAtomCommandInterrupted(result)) {
        setError(
          result._tag === "Success"
            ? (result.value.message ?? SIGN_IN_FAILED)
            : failureText(result, SIGN_IN_FAILED),
        );
      }
      return;
    }
    activeFlowId.current = step.flowId;
    setCode("");
    setFlow({ phase: "code", ...step });
    openSignInPage(step.url, reserved);
  };

  const submitCode = async (event: FormEvent) => {
    event.preventDefault();
    if (flow.phase !== "code" || code.trim().length === 0) return;
    const current = flow;
    setError(null);
    setFlow({ phase: "sending", flowId: current.flowId });
    const result = await respond({
      environmentId,
      input: {
        instanceId,
        flowId: current.flowId,
        interactionId: current.interactionId,
        response: { type: "credentials", values: { code: code.trim() } },
      },
    });
    if (result._tag !== "Success") {
      // The flow is still waiting for a code; let the person paste it again.
      setFlow(current);
      if (!isAtomCommandInterrupted(result)) {
        setError(failureText(result, "Claude did not take that code. Paste it again."));
      }
      return;
    }
    activeFlowId.current = null;
    setFlow({ phase: "idle" });
    const state = result.value;
    if (state.phase === "succeeded") {
      checkGeneration.current += 1;
      setCheck({ status: "authenticated", message: state.message ?? "Signed in to Claude." });
    } else if (state.phase === "failed" || state.phase === "cancelled") {
      setError(state.message ?? "Claude sign-in did not finish. Try again.");
    } else {
      // Still verifying after the wait: ask Claude directly.
      void runCheck();
    }
  };

  const cancelSignIn = async () => {
    const flowId = flow.phase === "code" || flow.phase === "sending" ? flow.flowId : null;
    activeFlowId.current = null;
    setFlow({ phase: "idle" });
    setError(null);
    if (flowId !== null) await cancel({ environmentId, input: { instanceId, flowId } });
  };

  const view = resolveClaudeSignInView(check, provider);
  const signingIn = flow.phase !== "idle";
  const icon = (
    <ProviderInstanceIcon driverKind={CLAUDE} displayName={displayName} iconClassName="size-5" />
  );

  if (signingIn) {
    return (
      <AgentRow
        icon={icon}
        name={displayName}
        busy={flow.phase === "starting" || flow.phase === "sending"}
        detail={
          flow.phase === "starting" ? (
            <Pending>Opening Claude sign-in…</Pending>
          ) : flow.phase === "sending" ? (
            <Pending>Checking the code with Claude…</Pending>
          ) : (
            "Finish signing in on the Claude page, then paste the code it shows you."
          )
        }
      >
        {flow.phase === "code" || flow.phase === "sending" ? (
          <form
            className="mt-3 flex flex-col gap-2 pl-8"
            onSubmit={(event) => void submitCode(event)}
          >
            <div className="flex min-w-0 items-center gap-2">
              <Input
                autoFocus
                aria-label="Code from the Claude page"
                placeholder="Paste code"
                autoComplete="off"
                spellCheck={false}
                value={code}
                disabled={flow.phase === "sending"}
                onChange={(event) => setCode(event.currentTarget.value)}
                className="min-w-0 flex-1"
                size="sm"
              />
              <Button
                size="sm"
                type="submit"
                disabled={flow.phase === "sending" || code.trim().length === 0}
              >
                {flow.phase === "sending" ? <Spinner size="xs" /> : null}
                Sign in
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              {flow.phase === "code" ? (
                <InlineButton tone="muted" onClick={() => openSignInPage(flow.url, null)}>
                  <ExternalLinkIcon className="size-3" />
                  Open the Claude page
                </InlineButton>
              ) : null}
              <InlineButton tone="muted" onClick={() => void cancelSignIn()}>
                Cancel
              </InlineButton>
            </div>
            {error ? (
              <p role="alert" className="text-xs text-destructive-foreground">
                {error}
              </p>
            ) : null}
          </form>
        ) : null}
      </AgentRow>
    );
  }

  return (
    <AgentRow
      icon={icon}
      name={displayName}
      busy={view.kind === "checking"}
      detail={
        view.kind === "checking" ? (
          <Pending>Checking your Claude sign-in…</Pending>
        ) : view.kind === "ready" ? (
          view.detail
        ) : (
          view.message
        )
      }
      trailing={
        view.kind === "ready" ? (
          <ReadyMark />
        ) : view.kind === "signedOut" ? (
          <Button size="sm" onClick={() => void signIn()}>
            Sign in to Claude
          </Button>
        ) : view.kind === "unknown" ? (
          <Button size="xs" variant="outline" onClick={() => void runCheck()}>
            Try again
          </Button>
        ) : null
      }
    >
      {error ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 pl-8 text-xs">
          <p role="alert" className="text-destructive-foreground">
            {error}
          </p>
          {terminalAvailable ? (
            <InlineButton tone="muted" onClick={onOpenTerminal}>
              <TerminalIcon className="size-3" />
              Sign in with a terminal
            </InlineButton>
          ) : null}
        </div>
      ) : null}
    </AgentRow>
  );
}

/** Whether this connection may run the sign-in check (it can mark Claude signed out). */
export function useCanVerifyProviderAuth(environmentId: EnvironmentId): boolean {
  return useAtomValue(serverEnvironment.verifyProviderAuth.permissionAtom(environmentId));
}
