import {
  ClaudeSettings,
  CodexSettings,
  type ExecutionEnvironmentPlatformOs,
  type OrgSignInPhase,
  type ProviderAuthVerification,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);
const decodeCodexSettings = Schema.decodeUnknownOption(CodexSettings);
const SAFE_SHELL_BINARY_PATTERN = /^[A-Za-z0-9_./:\\-]+$/;

function quoteProviderBinary(
  binaryPath: string,
  fallback: string,
  platform: ExecutionEnvironmentPlatformOs,
): string {
  if (
    SAFE_SHELL_BINARY_PATTERN.test(binaryPath) &&
    (platform === "windows" || !binaryPath.includes("\\"))
  ) {
    return binaryPath;
  }
  if (platform === "windows") return `& '${binaryPath.replaceAll("'", "''")}'`;
  if (platform === "darwin" || platform === "linux") {
    if (binaryPath.startsWith("~/") || binaryPath.startsWith("~\\")) {
      return `~/'${binaryPath.slice(2).replaceAll("'", `'"'"'`)}'`;
    }
    return `'${binaryPath.replaceAll("'", `'"'"'`)}'`;
  }
  return fallback;
}

export function getOnboardingProviderState(provider: ServerProvider | undefined) {
  if (provider === undefined) return "checking";
  if (!provider.enabled || provider.status === "disabled") return "disabled";
  if (!provider.installed && provider.status === "warning" && provider.auth.status === "unknown")
    return "checking";
  if (!provider.installed) return "install";
  if (provider.auth.status === "unauthenticated") return "signIn";
  if (provider.status === "ready") return "ready";
  return "attention";
}

const PROVIDER_STATE_PRIORITY = {
  checking: 0,
  disabled: 1,
  install: 2,
  attention: 3,
  signIn: 4,
  ready: 5,
} as const;

export function selectOnboardingProvidersByDriver(
  providers: ReadonlyArray<ServerProvider> | null | undefined,
) {
  const providersByDriver = new Map<string, ServerProvider>();

  for (const provider of providers ?? []) {
    const existing = providersByDriver.get(provider.driver);
    if (
      existing === undefined ||
      PROVIDER_STATE_PRIORITY[getOnboardingProviderState(provider)] >
        PROVIDER_STATE_PRIORITY[getOnboardingProviderState(existing)]
    ) {
      providersByDriver.set(provider.driver, provider);
    }
  }

  return providersByDriver;
}

// These need no Node/npm and install where provider maintenance recognizes native binaries.
const NATIVE_INSTALL_COMMANDS = {
  claudeAgent: {
    windows: "irm https://claude.ai/install.ps1 | iex",
    posix: "curl -fsSL https://claude.ai/install.sh | bash",
  },
  codex: {
    windows: "irm https://chatgpt.com/codex/install.ps1 | iex",
    posix: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
  },
} as const;

export function resolveOnboardingProviderInstallCommand(
  driver: keyof typeof NATIVE_INSTALL_COMMANDS,
  platform: ExecutionEnvironmentPlatformOs,
): string {
  const commands = NATIVE_INSTALL_COMMANDS[driver];
  return platform === "windows" ? commands.windows : commands.posix;
}

// exowatt: Phi is the default agent; onboarding shows it first, ready once it has models.
export type OnboardingPhiState =
  | { readonly kind: "checking" }
  | { readonly kind: "ready"; readonly modelCount: number }
  | { readonly kind: "settingUp" }
  | { readonly kind: "pending" }
  | { readonly kind: "connect" }
  | { readonly kind: "attention" };

/**
 * `orgPhase` is the "Sign in with <organization>" phase on this computer, or null when the
 * computer has no org sign-in (another computer, or a build without one).
 */
export function getOnboardingPhiState(
  provider: ServerProvider | undefined,
  orgPhase: OrgSignInPhase | null,
): OnboardingPhiState {
  const state = getOnboardingProviderState(provider);
  if (state === "ready" && provider !== undefined && provider.models.length > 0) {
    return { kind: "ready", modelCount: provider.models.length };
  }
  if (orgPhase === "waiting" || orgPhase === "setting-up") return { kind: "settingUp" };
  if (orgPhase === "pending-approval") return { kind: "pending" };
  // A finished sign-in re-probes Phi; until the new snapshot lands Phi is still loading.
  if (state === "checking" || (orgPhase === "ready" && state !== "disabled")) {
    return { kind: "checking" };
  }
  if (orgPhase === "signed-out") return { kind: "connect" };
  return { kind: "attention" };
}

/** Every list of agents starts with Phi; the rest keep their order. */
export function selectOnboardingPhiProvider(
  providers: ReadonlyArray<ServerProvider> | null | undefined,
): ServerProvider | undefined {
  const phi = (providers ?? []).filter((provider) => provider.driver === "phi");
  return phi.find((provider) => provider.instanceId === "phi") ?? phi[0];
}

/** Claude's status probe cannot see an expired login, so onboarding sends it one real prompt. */
export function shouldVerifyClaudeSignIn(provider: ServerProvider | undefined): boolean {
  return (
    provider !== undefined &&
    provider.driver === "claudeAgent" &&
    provider.enabled &&
    provider.status !== "disabled" &&
    provider.installed
  );
}

export type ClaudeSignInCheck =
  | { readonly status: "checking" }
  | Pick<ProviderAuthVerification, "status" | "message">;

export type ClaudeSignInView =
  | { readonly kind: "checking" }
  | { readonly kind: "ready"; readonly detail: string }
  | { readonly kind: "signedOut"; readonly message: string }
  | { readonly kind: "unknown"; readonly message: string };

const CLAUDE_SIGNED_OUT_FALLBACK = "Sign in to Claude to use it in P3.";

export function resolveClaudeSignInView(
  check: ClaudeSignInCheck,
  provider: ServerProvider | undefined,
): ClaudeSignInView {
  switch (check.status) {
    case "checking":
      return { kind: "checking" };
    case "authenticated": {
      const email = provider?.auth.email?.trim();
      const label = provider?.auth.label?.trim();
      return {
        kind: "ready",
        detail: email ? `Signed in as ${email}` : label ? `Signed in · ${label}` : "Ready to code.",
      };
    }
    case "unauthenticated":
      return { kind: "signedOut", message: check.message.trim() || CLAUDE_SIGNED_OUT_FALLBACK };
    case "unknown":
      return {
        kind: "unknown",
        message: check.message.trim() || "P3 could not check your Claude sign-in.",
      };
  }
}

export function resolveOnboardingProviderLoginCommand(
  provider: ServerProvider,
  settings: ServerSettings,
  platform: ExecutionEnvironmentPlatformOs,
): string {
  const instance = settings.providerInstances[provider.instanceId];

  if (provider.driver === "claudeAgent") {
    const config = decodeClaudeSettings(instance?.config ?? {});
    const binaryPath = Option.isSome(config) ? config.value.binaryPath : "claude";
    return `${quoteProviderBinary(binaryPath, "claude", platform)} auth login`;
  }

  if (provider.driver === "codex") {
    const config = decodeCodexSettings(instance?.config ?? {});
    const binaryPath = Option.isSome(config) ? config.value.binaryPath : "codex";
    return `${quoteProviderBinary(binaryPath, "codex", platform)} login`;
  }

  return provider.driver;
}
