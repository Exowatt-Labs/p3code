import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  getOnboardingPhiState,
  getOnboardingProviderState,
  resolveClaudeSignInView,
  resolveOnboardingProviderLoginCommand,
  selectOnboardingPhiProvider,
  selectOnboardingProvidersByDriver,
  shouldVerifyClaudeSignIn,
} from "./providerReadiness.logic";

const readyCodex: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "unknown" },
  checkedAt: "2026-08-23T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};

describe("getOnboardingProviderState", () => {
  it("treats authenticated providers as ready only when their provider status is ready", () => {
    expect(getOnboardingProviderState({ ...readyCodex, auth: { status: "authenticated" } })).toBe(
      "ready",
    );
    expect(
      getOnboardingProviderState({
        ...readyCodex,
        auth: { status: "authenticated" },
        status: "error",
      }),
    ).toBe("attention");
    expect(
      getOnboardingProviderState({
        ...readyCodex,
        auth: { status: "authenticated" },
        status: "warning",
      }),
    ).toBe("attention");
  });

  it("offers sign-in only when the server reports an authentication failure", () => {
    expect(
      getOnboardingProviderState({
        ...readyCodex,
        status: "error",
        auth: { status: "unauthenticated" },
      }),
    ).toBe("signIn");
    expect(getOnboardingProviderState({ ...readyCodex, status: "error" })).toBe("attention");
    expect(getOnboardingProviderState({ ...readyCodex, status: "warning" })).toBe("attention");
  });

  it("does not offer installation or sign-in for disabled providers", () => {
    expect(getOnboardingProviderState({ ...readyCodex, enabled: false, installed: false })).toBe(
      "disabled",
    );
    expect(getOnboardingProviderState({ ...readyCodex, status: "disabled" })).toBe("disabled");
  });

  it("offers installation only when an enabled provider is missing", () => {
    expect(getOnboardingProviderState({ ...readyCodex, installed: false, status: "error" })).toBe(
      "install",
    );
  });
});

describe("selectOnboardingProvidersByDriver", () => {
  it("prefers a ready instance with unknown authentication to an unauthenticated instance", () => {
    const signedOutCodex: ServerProvider = {
      ...readyCodex,
      instanceId: ProviderInstanceId.make("codex_work"),
      status: "error",
      auth: { status: "unauthenticated" },
    };

    expect(selectOnboardingProvidersByDriver([signedOutCodex, readyCodex]).get("codex")).toBe(
      readyCodex,
    );
  });

  it("prefers a provider with an actionable sign-in over a failed provider", () => {
    const failedCodex: ServerProvider = { ...readyCodex, status: "error" };
    const signedOutCodex: ServerProvider = {
      ...readyCodex,
      instanceId: ProviderInstanceId.make("codex_work"),
      status: "error",
      auth: { status: "unauthenticated" },
    };

    expect(selectOnboardingProvidersByDriver([failedCodex, signedOutCodex]).get("codex")).toBe(
      signedOutCodex,
    );
  });

  it("prefers installed providers over missing or disabled instances", () => {
    const disabledCodex: ServerProvider = { ...readyCodex, enabled: false };
    const missingCodex: ServerProvider = {
      ...readyCodex,
      instanceId: ProviderInstanceId.make("codex_work"),
      installed: false,
      status: "error",
    };

    expect(
      selectOnboardingProvidersByDriver([disabledCodex, missingCodex, readyCodex]).get("codex"),
    ).toBe(readyCodex);
  });
});

describe("resolveOnboardingProviderLoginCommand", () => {
  it("uses the selected Codex account binary", () => {
    const provider = { ...readyCodex, instanceId: ProviderInstanceId.make("codex_work") };

    expect(
      resolveOnboardingProviderLoginCommand(
        provider,
        {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [provider.instanceId]: {
              driver: provider.driver,
              config: { binaryPath: "/opt/codex-work/bin/codex" },
            },
          },
        },
        "linux",
      ),
    ).toBe("/opt/codex-work/bin/codex login");
  });

  it("quotes a Codex path with spaces for PowerShell", () => {
    expect(
      resolveOnboardingProviderLoginCommand(
        readyCodex,
        {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [ProviderInstanceId.make("codex")]: {
              driver: ProviderDriverKind.make("codex"),
              config: {
                binaryPath: "C:\\Program Files\\Codex & Tools\\codex.exe",
              },
            },
          },
        },
        "windows",
      ),
    ).toBe("& 'C:\\Program Files\\Codex & Tools\\codex.exe' login");
  });

  it("quotes a Claude path with shell metacharacters on POSIX", () => {
    const provider: ServerProvider = {
      ...readyCodex,
      driver: ProviderDriverKind.make("claudeAgent"),
      instanceId: ProviderInstanceId.make("claude"),
    };

    expect(
      resolveOnboardingProviderLoginCommand(
        provider,
        {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [ProviderInstanceId.make("claude")]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              config: {
                binaryPath: "/opt/Claude Tools/$current/claude",
              },
            },
          },
        },
        "linux",
      ),
    ).toBe("'/opt/Claude Tools/$current/claude' auth login");
  });

  it.each([
    ["~/my tools/codex", "~/'my tools/codex' login"],
    ["~\\my tools/codex", "~/'my tools/codex' login"],
    ["~/tools/codex's build", `~/'tools/codex'"'"'s build' login`],
    ["~\\tools\\codex's build", `~/'tools\\codex'"'"'s build' login`],
    ["~/tools/codex; echo unsafe", "~/'tools/codex; echo unsafe' login"],
  ])("keeps the home prefix expandable while quoting %s", (binaryPath, expectedCommand) => {
    expect(
      resolveOnboardingProviderLoginCommand(
        readyCodex,
        {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [ProviderInstanceId.make("codex")]: {
              driver: ProviderDriverKind.make("codex"),
              config: {
                binaryPath,
              },
            },
          },
        },
        "linux",
      ),
    ).toBe(expectedCommand);
  });

  it("uses the default command when an old server reports an unknown shell", () => {
    expect(
      resolveOnboardingProviderLoginCommand(
        readyCodex,
        {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [ProviderInstanceId.make("codex")]: {
              driver: ProviderDriverKind.make("codex"),
              config: {
                binaryPath: "/opt/Codex Tools/codex",
              },
            },
          },
        },
        "unknown",
      ),
    ).toBe("codex login");
  });
});

const model = (slug: string) => ({
  slug,
  name: slug,
  isCustom: false,
  capabilities: null,
});

const readyPhi: ServerProvider = {
  ...readyCodex,
  instanceId: ProviderInstanceId.make("phi"),
  driver: ProviderDriverKind.make("phi"),
  auth: { status: "authenticated", type: "pi" },
  models: [model("exowatt/opus"), model("exowatt/sonnet")] as ServerProvider["models"],
};

const readyClaude: ServerProvider = {
  ...readyCodex,
  instanceId: ProviderInstanceId.make("claudeAgent"),
  driver: ProviderDriverKind.make("claudeAgent"),
  auth: { status: "authenticated" },
};

describe("getOnboardingPhiState", () => {
  it("is ready once Phi reports models, whatever the org sign-in says", () => {
    expect(getOnboardingPhiState(readyPhi, "ready")).toEqual({ kind: "ready", modelCount: 2 });
    expect(getOnboardingPhiState(readyPhi, null)).toEqual({ kind: "ready", modelCount: 2 });
    expect(getOnboardingPhiState(readyPhi, "signed-out")).toEqual({
      kind: "ready",
      modelCount: 2,
    });
  });

  it("points to the Connect step while the org sign-in is missing", () => {
    const signedOut = {
      ...readyPhi,
      status: "warning",
      auth: { status: "unauthenticated" },
      models: [],
    } satisfies ServerProvider;
    expect(getOnboardingPhiState(signedOut, "signed-out")).toEqual({ kind: "connect" });
    expect(getOnboardingPhiState({ ...readyPhi, models: [] }, "signed-out")).toEqual({
      kind: "connect",
    });
    // Without an org sign-in there is no Connect step to point to.
    expect(getOnboardingPhiState(signedOut, null)).toEqual({ kind: "attention" });
  });

  it("follows a sign-in in progress or waiting for approval", () => {
    expect(getOnboardingPhiState(undefined, "waiting")).toEqual({ kind: "settingUp" });
    expect(getOnboardingPhiState(undefined, "setting-up")).toEqual({ kind: "settingUp" });
    expect(getOnboardingPhiState(undefined, "pending-approval")).toEqual({ kind: "pending" });
  });

  it("keeps checking while Phi reloads after the org sign-in", () => {
    expect(getOnboardingPhiState(undefined, null)).toEqual({ kind: "checking" });
    expect(getOnboardingPhiState({ ...readyPhi, models: [] }, "ready")).toEqual({
      kind: "checking",
    });
  });
});

describe("selectOnboardingPhiProvider", () => {
  it("prefers the default Phi instance", () => {
    const work = { ...readyPhi, instanceId: ProviderInstanceId.make("phi_work") };
    expect(selectOnboardingPhiProvider([readyCodex, work, readyPhi])).toBe(readyPhi);
    expect(selectOnboardingPhiProvider([readyCodex, work])).toBe(work);
    expect(selectOnboardingPhiProvider([readyCodex])).toBeUndefined();
    expect(selectOnboardingPhiProvider(null)).toBeUndefined();
  });
});

describe("shouldVerifyClaudeSignIn", () => {
  it("checks an installed, enabled Claude only", () => {
    expect(shouldVerifyClaudeSignIn(readyClaude)).toBe(true);
    // The probe reads an expired login as signed in, so a signed-out snapshot is checked too.
    expect(
      shouldVerifyClaudeSignIn({
        ...readyClaude,
        status: "error",
        auth: { status: "unauthenticated" },
      }),
    ).toBe(true);
    expect(shouldVerifyClaudeSignIn({ ...readyClaude, installed: false })).toBe(false);
    expect(shouldVerifyClaudeSignIn({ ...readyClaude, enabled: false })).toBe(false);
    expect(shouldVerifyClaudeSignIn({ ...readyClaude, status: "disabled" })).toBe(false);
    expect(shouldVerifyClaudeSignIn(readyCodex)).toBe(false);
    expect(shouldVerifyClaudeSignIn(undefined)).toBe(false);
  });
});

describe("resolveClaudeSignInView", () => {
  it("names the account when Claude answered", () => {
    expect(
      resolveClaudeSignInView(
        { status: "authenticated", message: "Signed in to Claude." },
        { ...readyClaude, auth: { status: "authenticated", email: "ada@example.com" } },
      ),
    ).toEqual({ kind: "ready", detail: "Signed in as ada@example.com" });
    expect(
      resolveClaudeSignInView(
        { status: "authenticated", message: "Signed in to Claude." },
        { ...readyClaude, auth: { status: "authenticated", label: "Claude Max" } },
      ),
    ).toEqual({ kind: "ready", detail: "Signed in \u00b7 Claude Max" });
    expect(resolveClaudeSignInView({ status: "authenticated", message: "" }, readyClaude)).toEqual({
      kind: "ready",
      detail: "Ready to code.",
    });
  });

  it("shows the server's sign-in copy when Claude is signed out", () => {
    expect(
      resolveClaudeSignInView(
        {
          status: "unauthenticated",
          message: "Your Claude session has expired. Sign in again to use Claude in P3.",
        },
        readyClaude,
      ),
    ).toEqual({
      kind: "signedOut",
      message: "Your Claude session has expired. Sign in again to use Claude in P3.",
    });
    expect(
      resolveClaudeSignInView({ status: "unauthenticated", message: " " }, readyClaude),
    ).toEqual({ kind: "signedOut", message: "Sign in to Claude to use it in P3." });
  });

  it("keeps checking and unknown results apart", () => {
    expect(resolveClaudeSignInView({ status: "checking" }, readyClaude)).toEqual({
      kind: "checking",
    });
    expect(
      resolveClaudeSignInView(
        { status: "unknown", message: "Claude did not answer within 30 seconds." },
        readyClaude,
      ),
    ).toEqual({ kind: "unknown", message: "Claude did not answer within 30 seconds." });
  });
});
