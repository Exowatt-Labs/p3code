import { RegistryContext } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type AuthSessionState,
  type OrgSignInStatus,
  type ServerProvider,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";

// exowatt: the Welcome page lists Phi first and checks the Claude sign-in with a real prompt.
const state = vi.hoisted(() => ({
  sessions: new Map<string, unknown>(),
  providers: null as unknown,
  orgStatus: null as unknown,
  refreshProviders: vi.fn(),
  verifyAuth: vi.fn(),
  startAuth: vi.fn(),
  respondAuth: vi.fn(),
  cancelAuth: vi.fn(),
}));

vi.mock(import("@t3tools/client-runtime/state/session"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    createEnvironmentSessionAtoms: ((runtime: never) => ({
      ...actual.createEnvironmentSessionAtoms(runtime),
      sessionStateAtom: (id: EnvironmentId) => state.sessions.get(id),
    })) as never,
  };
});
vi.mock(import("../../cloud/publicConfig"), async (original) => ({
  ...(await original()),
  hasCloudPublicConfig: () => false,
}));
vi.mock(import("../../state/environments"), async (original) => {
  const primary = {
    environmentId: "primary",
    label: "This Mac",
    connection: { phase: "connected" },
    entry: { enabled: true, target: { _tag: "DirectConnectionTarget" } },
  };
  return {
    ...(await original()),
    usePrimaryEnvironment: (() => primary) as never,
    usePrimaryEnvironmentId: (() => "primary") as never,
    useEnvironments: (() => ({ environments: [primary] })) as never,
  };
});
vi.mock(import("../../onboarding/useProjectScans"), async (original) => ({
  ...(await original()),
  useProjectScans: ((ids: readonly EnvironmentId[]) =>
    ids.map((environmentId) => ({
      environmentId,
      data: { candidates: [], truncated: false },
      isPending: false,
      error: null,
      refresh: () => undefined,
    }))) as never,
}));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => state.providers) as never,
      configValueAtom: (() => Atom.make(null)) as never,
      refreshProviders: "refreshProviders" as never,
      verifyProviderAuth: "verifyAuth" as never,
      startProviderAuth: "startAuth" as never,
      respondProviderAuth: "respondAuth" as never,
      cancelProviderAuth: "cancelAuth" as never,
    },
  };
});
vi.mock(import("../../state/orgSignIn"), async (original) => ({
  ...(await original()),
  orgSignInEnvironment: { status: () => state.orgStatus } as never,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((
    command: "refreshProviders" | "verifyAuth" | "startAuth" | "respondAuth" | "cancelAuth",
  ) => state[command]) as never,
}));
vi.mock(import("./OnboardingAgentCards"), async (original) => ({
  ...(await original()),
  useCanVerifyProviderAuth: () => true,
}));

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { WelcomePage } from "./WelcomePage";

const primaryId = EnvironmentId.make("primary");
const claudeId = ProviderInstanceId.make("claudeAgent");
const SIGN_IN_URL = "https://claude.com/cai/oauth/authorize?code=true&state=synthetic";

const model = (slug: string) => ({ slug, name: slug, isCustom: false, capabilities: null });
const provider = (fields: Partial<ServerProvider> & Pick<ServerProvider, "driver">) =>
  ({
    instanceId: ProviderInstanceId.make(fields.driver),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-10T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...fields,
  }) as ServerProvider;
const phi = provider({
  driver: ProviderDriverKind.make("phi"),
  displayName: "Phi",
  models: [model("exowatt/opus"), model("exowatt/sonnet")] as ServerProvider["models"],
});
const claude = provider({
  driver: ProviderDriverKind.make("claudeAgent"),
  displayName: "Claude",
  auth: { status: "authenticated", email: "ada@example.com" },
});

function org(phase: OrgSignInStatus["phase"]): OrgSignInStatus {
  return {
    phase,
    organization: "Exowatt",
    userCode: null,
    verifyUrl: null,
    expiresAt: null,
    person: null,
    tier: null,
    modelCount: null,
    message: null,
    progress: null,
    error: null,
    lastSyncedAt: null,
  };
}

function session(): AuthSessionState {
  return {
    authenticated: true,
    scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope, AuthProvidersManageScope],
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["bearer-access-token"],
      sessionCookieName: "t3_session",
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

const verification = (status: "authenticated" | "unauthenticated" | "unknown", message: string) =>
  AsyncResult.success({
    instanceId: claudeId,
    status,
    message,
    checkedAt: "2026-11-10T00:00:00.000Z",
  });

function setup(providers: ReadonlyArray<ServerProvider>, orgPhase: OrgSignInStatus["phase"]) {
  state.sessions.clear();
  state.sessions.set(primaryId, Atom.make(AsyncResult.success(session())).pipe(Atom.keepAlive));
  state.providers = Atom.make(providers).pipe(Atom.keepAlive);
  state.orgStatus = Atom.make(AsyncResult.success(org(orgPhase))).pipe(Atom.keepAlive);
  state.refreshProviders.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.verifyAuth.mockReset();
  state.startAuth.mockReset();
  state.respondAuth.mockReset();
  state.cancelAuth.mockReset().mockResolvedValue(AsyncResult.success(undefined));
}

function pageText() {
  return document.body.textContent ?? "";
}

function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

async function click(label: string) {
  const target = button(label);
  expect(target.disabled).toBe(false);
  await act(async () => target.click());
}

const mountAgents = () =>
  render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <WelcomePage environmentId={primaryId} onDone={() => undefined} />
    </RegistryContext.Provider>,
  );

it("lists Phi first and shows a checked Claude sign-in as ready", async () => {
  setup([claude, phi], "ready");
  const check = deferred<ReturnType<typeof verification>>();
  state.verifyAuth.mockReturnValueOnce(check.promise);
  await using _screen = await mountAgents();

  const text = pageText();
  expect(text.indexOf("Phi")).toBeLessThan(text.indexOf("Claude"));
  expect(text).toContain("Ready to code with 2 models.");
  expect(text).toContain("Checking your Claude sign-in…");
  expect(state.verifyAuth).toHaveBeenCalledWith({
    environmentId: primaryId,
    input: { instanceId: claudeId },
  });

  await act(async () => {
    check.resolve(verification("authenticated", "Signed in to Claude."));
    await check.promise;
  });
  expect(pageText()).toContain("Signed in as ada@example.com");
  expect(pageText()).not.toContain("Sign in to Claude");
  // Never blocks: Start stays available.
  expect(button("Start").disabled).toBe(false);
});

it("signs in to Claude with the code from Claude's page, then shows it ready", async () => {
  setup([phi, claude], "ready");
  state.verifyAuth.mockResolvedValueOnce(
    verification(
      "unauthenticated",
      "Your Claude session has expired. Sign in again to use Claude in P3.",
    ),
  );
  const reserved = { opener: {}, location: { href: "" }, close: vi.fn() };
  using _open = vi.spyOn(window, "open").mockReturnValue(reserved as unknown as Window);
  state.startAuth.mockResolvedValueOnce(
    AsyncResult.success({
      instanceId: claudeId,
      phase: "waiting",
      flowId: "flow-1",
      authorizationUrl: SIGN_IN_URL,
      expiresAt: null,
      message: "Sign in on the Claude page, then paste the code it shows you.",
      interaction: {
        type: "credentials",
        id: "flow-1",
        fields: [{ name: "code", label: "Code from the Claude page", secret: false }],
      },
    }),
  );
  state.respondAuth.mockResolvedValueOnce(
    AsyncResult.success({
      instanceId: claudeId,
      phase: "succeeded",
      flowId: "flow-1",
      authorizationUrl: null,
      expiresAt: null,
      message: "Signed in to Claude.",
    }),
  );
  await using _screen = await mountAgents();

  await vi.waitFor(() =>
    expect(pageText()).toContain(
      "Your Claude session has expired. Sign in again to use Claude in P3.",
    ),
  );
  await click("Sign in to Claude");
  expect(state.startAuth).toHaveBeenCalledWith({
    environmentId: primaryId,
    input: { instanceId: claudeId },
  });
  // The tab reserved during the click goes to Claude's sign-in page.
  expect(reserved.location.href).toBe(SIGN_IN_URL);

  const input = document.querySelector<HTMLInputElement>(
    'input[aria-label="Code from the Claude page"]',
  );
  expect(input).not.toBeNull();
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setValue.call(input, "abc#state");
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Sign in");
  expect(state.respondAuth).toHaveBeenCalledWith({
    environmentId: primaryId,
    input: {
      instanceId: claudeId,
      flowId: "flow-1",
      interactionId: "flow-1",
      response: { type: "credentials", values: { code: "abc#state" } },
    },
  });
  await vi.waitFor(() => expect(pageText()).toContain("Signed in as ada@example.com"));
  expect(pageText()).not.toContain("Sign in to Claude");
});

it("offers a quiet retry when the check cannot reach Claude", async () => {
  setup([phi, claude], "ready");
  state.verifyAuth
    .mockResolvedValueOnce(verification("unknown", "Claude did not answer within 30 seconds."))
    .mockResolvedValueOnce(verification("authenticated", "Signed in to Claude."));
  await using _screen = await mountAgents();

  await vi.waitFor(() => expect(pageText()).toContain("Claude did not answer within 30 seconds."));
  await click("Try again");
  await vi.waitFor(() => expect(pageText()).toContain("Signed in as ada@example.com"));
  expect(state.verifyAuth).toHaveBeenCalledTimes(2);
});

it("asks for the org sign-in on the page until it is done", async () => {
  setup(
    [
      {
        ...phi,
        status: "warning",
        auth: { status: "unauthenticated" },
        models: [],
      },
    ],
    "signed-out",
  );
  await using _screen = await mountAgents();

  expect(pageText()).toContain("Sign in with Exowatt above to set up Phi.");
});
