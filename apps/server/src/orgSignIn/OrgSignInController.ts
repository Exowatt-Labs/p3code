// @effect-diagnostics globalDate:off - sign-in stamps sync times and code expiry.
// @effect-diagnostics globalTimers:off - plain async state machine; timers are cleared in dispose().
/**
 * The "Sign in with <organization>" state machine: device code → poll → bootstrap → apply to
 * this machine, then re-bootstrap on launch and on the server's schedule. A 401 from the
 * server means the sign-in is gone: the key comes off this machine and the person signs in again.
 * Plain async with injected effects so tests run it against a fake connect server.
 */
import {
  type ManagedPhiModelPicker,
  managedOrganizationConnectUrl,
  managedOrganizationName,
  type ManagedPolicyDocument,
  type ModelSelection,
  ProviderInstanceId,
  type OrgSignInPerson,
  type OrgSignInStartInput,
  type OrgSignInStatus,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";

import {
  type LoopbackCallback,
  type LoopbackListener,
  type LoopbackOutcome,
  openLoopbackListener,
  usableAuthorizeUrl,
} from "./orgSignInLoopback.ts";
import {
  type Bootstrap,
  ConnectHttpError,
  decodeDefaultEfforts,
  decodeFeaturedModels,
  decodeModelPicker,
  ensureGatewayProvider,
  ensureModelPickerReasoning,
  ensureHubLogin,
  ensurePhi,
  ensurePhiDefaultModel,
  exchangeAuthorizationCode,
  fetchBootstrap,
  installBundles,
  isValidCredential,
  isValidMcpServer,
  type OrgSignInHost,
  type PhiDefaultEffort,
  pollDeviceFlow,
  OTLP_HEADERS,
  readCredential,
  readLocalGatewayKey,
  readTelemetryHeaders,
  removeCredential,
  removeGatewayKey,
  removeHubLogin,
  removeTelemetryHeaders,
  repairGatewayKeyRef,
  resolveDefaultModel,
  restrictDefaultEfforts,
  restrictFeaturedModels,
  restrictModelPicker,
  saveCredential,
  saveGatewayKey,
  saveTelemetryHeaders,
  sha256Hex,
  signOutRemote,
  startDeviceFlow,
} from "./orgSignInMachine.ts";
import { orgTelemetryVariables, type OrgTelemetry } from "./OrgSignInEnvironment.ts";

/** The organization and sign-in server a build offers when no managed policy names one. */
export interface OrgSignInServer {
  readonly organization: string;
  readonly connectUrl: string;
}

// exowatt: P3 Cloud, so "Sign in with Exowatt" works without a policy (the Homebrew cask
// installs none). A policy's own connectUrl replaces it; an empty one turns sign-in off.
export const BUILT_IN_ORG_SIGN_IN: OrgSignInServer | null = {
  organization: "Exowatt",
  connectUrl: "https://p3cloud.apps.exowatt.com",
};

/**
 * exowatt: which providers and Phi models the organization lets P3 Code offer, as P3 keeps the
 * bootstrap's `policy`. `phi` is always among the providers; `phiModels: null` means every model.
 */
export interface OrgProviderPolicy {
  readonly providers: ReadonlyArray<string>;
  readonly phiModels: ReadonlyArray<string> | null;
  readonly defaultModel: string | null;
  readonly fingerprint: string | null;
  /** The simple Phi picker, with only allowed models; `null` keeps the regular picker. */
  readonly modelPicker: ManagedPhiModelPicker | null;
  /** Per allowed model, the Phi thinking level it starts at; absent when none is set. */
  readonly defaultEfforts?: Readonly<Record<string, string>>;
  /** exowatt: the allowed Phi models the organization features, in its order; absent when none. */
  readonly phiFeatured?: ReadonlyArray<string>;
}

// exowatt: what applies while sign-in is on and P3 Cloud has sent no policy (signed out, not yet
// synced, or a server too old to send one): Phi only, with every Phi model.
export const BUILT_IN_ORG_POLICY: OrgProviderPolicy = {
  providers: ["phi"],
  phiModels: null,
  defaultModel: null,
  fingerprint: null,
  modelPicker: null,
};

/** Where the sign-in record lives in the server's secret store. */
export const ORG_SIGN_IN_SECRET = "org-sign-in";

const policyEntries = (values: ReadonlyArray<string> | null | undefined) => [
  ...new Set((values ?? []).map((value) => value.trim()).filter((value) => value.length > 0)),
];

const allowedPhiModels = (policy: NonNullable<Bootstrap["policy"]>) => {
  const listed = policyEntries(policy.phi_models?.allowed);
  // An empty list never locks someone out of every model.
  return listed.length === 0 ? null : listed;
};

/** The bootstrap's default efforts for the models its policy allows, with their effort maps. */
const bootstrapDefaultEfforts = (
  policy: Bootstrap["policy"],
): Readonly<Record<string, PhiDefaultEffort>> =>
  policy == null
    ? {}
    : restrictDefaultEfforts(
        decodeDefaultEfforts(policy.default_efforts),
        allowedPhiModels(policy),
      );

/** The bootstrap's policy as P3 keeps it; `null` when the server sent none. */
export function orgPolicyFromBootstrap(policy: Bootstrap["policy"]): OrgProviderPolicy | null {
  if (policy == null) return null;
  const phiModels = allowedPhiModels(policy);
  const picker = decodeModelPicker(policy.model_picker);
  const defaultEfforts = Object.fromEntries(
    Object.entries(bootstrapDefaultEfforts(policy)).map(([slug, entry]) => [slug, entry.level]),
  );
  const phiFeatured = restrictFeaturedModels(
    decodeFeaturedModels(policy.phi_models?.featured) ?? [],
    phiModels,
  );
  return {
    providers: policyEntries(["phi", ...(policy.providers?.allowed ?? [])]),
    phiModels,
    defaultModel: policy.default_model?.trim() || null,
    fingerprint: policy.fingerprint?.trim() || null,
    // Only models the policy allows.
    modelPicker: picker === null ? null : restrictModelPicker(picker, phiModels),
    ...(Object.keys(defaultEfforts).length === 0 ? {} : { defaultEfforts }),
    ...(phiFeatured.length === 0 ? {} : { phiFeatured }),
  };
}

/**
 * A kept policy in today's shape: sign-ins stored before the simple picker lack its key, and
 * those stored before tiers a picker's `tiers` (read as every model under each effort).
 */
const normalizeOrgPolicy = (
  policy: (Omit<OrgProviderPolicy, "modelPicker"> & Partial<OrgProviderPolicy>) | null | undefined,
): OrgProviderPolicy | null =>
  policy == null
    ? null
    : {
        providers: policy.providers,
        phiModels: policy.phiModels,
        defaultModel: policy.defaultModel,
        fingerprint: policy.fingerprint,
        modelPicker: policy.modelPicker ?? null,
        ...(policy.defaultEfforts === undefined || Object.keys(policy.defaultEfforts).length === 0
          ? {}
          : { defaultEfforts: policy.defaultEfforts }),
        ...(policy.phiFeatured === undefined || policy.phiFeatured.length === 0
          ? {}
          : { phiFeatured: policy.phiFeatured }),
      };

/** Whether two kept policies say the same; `null` is the built-in default. */
export const sameOrgPolicy = (a: OrgProviderPolicy | null, b: OrgProviderPolicy | null) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * The cloud policy a stored sign-in kept for `connectUrl`, so it holds across an offline restart;
 * `null` when signed out or none was received.
 */
export function storedOrgPolicy(
  raw: string | null,
  connectUrl: string | null,
): OrgProviderPolicy | null {
  if (raw === null || connectUrl === null) return null;
  try {
    const stored = JSON.parse(raw) as Partial<StoredOrgSignIn>;
    return stored.connectUrl === connectUrl && stored.token
      ? normalizeOrgPolicy(stored.policy)
      : null;
  } catch {
    return null;
  }
}

/**
 * exowatt: the settings that make a new organization default P3's model for new threads: P3's
 * default, unless the person set their own (personal-default), and each project default that
 * still names the one sign-in applied before.
 */
export function orgDefaultModelPatch(
  settings: Pick<ServerSettings, "projectSettingsOverrides"> &
    Partial<Pick<ServerSettings, "defaultModelSelectionSource">>,
  next: ModelSelection,
  previousModel: string | null,
): ServerSettingsPatch {
  const moved = Object.entries(settings.projectSettingsOverrides).filter(
    ([, overrides]) =>
      previousModel !== null &&
      overrides.defaultModelSelection?.instanceId === next.instanceId &&
      overrides.defaultModelSelection.model === previousModel,
  );
  return {
    ...(settings.defaultModelSelectionSource === "person"
      ? {}
      : { defaultModelSelection: next, defaultModelSelectionSource: "organization" as const }),
    ...(moved.length === 0
      ? {}
      : {
          projectSettingsOverrides: Object.fromEntries(
            moved.map(([projectId, overrides]) => [
              projectId,
              { ...overrides, defaultModelSelection: next },
            ]),
          ),
        }),
  };
}

/** Which organization to sign in to, and where: the policy's server, else the build's. */
export function resolveOrgSignInServer(
  organization: ManagedPolicyDocument["organization"] | undefined,
  builtIn: OrgSignInServer | null,
): { readonly organization: string | null; readonly connectUrl: string | null } {
  const name = organization === undefined ? null : managedOrganizationName(organization);
  const connectUrl =
    organization === undefined ? undefined : managedOrganizationConnectUrl(organization);
  if (connectUrl) return { organization: name, connectUrl };
  if (connectUrl === undefined && builtIn !== null) return builtIn;
  return { organization: name, connectUrl: null };
}

/** The signed-in person's email, which phi uses as its canonical user identity. */
const PHI_USER_EMAIL_ENV = "PHI_USER_EMAIL";

interface StoredCredential {
  readonly id: string;
  readonly env: string;
  readonly sha256: string;
}

/** exowatt: the org's OTel settings P3 last applied; the headers themselves are a secret. */
interface StoredTelemetry {
  readonly endpoint: string;
  readonly protocol: string | null;
  readonly headersSha256: string | null;
}

const OTLP_PROTOCOLS = new Set(["http/protobuf", "http/json", "grpc"]);

/** What survives a restart. The token is a credential: it lives in the server's secret store. */
interface StoredOrgSignIn {
  readonly connectUrl: string;
  readonly deviceId: string;
  readonly token: string | null;
  readonly person: OrgSignInPerson | null;
  readonly tier: string | null;
  readonly status: "ready" | "pending-approval" | null;
  readonly message: string | null;
  readonly provider: string | null;
  readonly keySha256: string | null;
  /** Absent in sign-ins stored before P3 kept credentials. */
  readonly credentials?: ReadonlyArray<StoredCredential>;
  readonly modelCount?: number | null;
  readonly wroteHubConfig: boolean;
  readonly lastSyncedAt: string | null;
  /** exowatt: the last policy P3 Cloud sent; absent in sign-ins stored before P3 kept it. */
  readonly policy?: OrgProviderPolicy | null;
  /** exowatt: the org's OTel settings; absent in sign-ins stored before P3 kept them. */
  readonly telemetry?: StoredTelemetry | null;
  /**
   * exowatt: the organization default P3 last applied, as `provider/model`; absent in sign-ins
   * stored before P3 kept it. Kept across sign-out, so only a new default moves the person's.
   */
  readonly appliedDefaultModel?: string;
  /** exowatt: personal-default. The instance `appliedDefaultModel` runs on. */
  readonly appliedDefaultInstanceId?: string;
  /**
   * exowatt: P3 already turned on prompt suggestions for this machine's sign-in, so a person who
   * turns them off keeps them off. Kept across sign-out like `appliedDefaultModel`.
   */
  readonly enabledPromptSuggestions?: true;
}

export interface OrgSignInControllerDeps {
  readonly organization: string | null;
  /** `null` turns the whole feature off: nothing is read, written or fetched. */
  readonly connectUrl: string | null;
  readonly deviceName: string;
  readonly load: () => Promise<string | null>;
  readonly save: (value: string | null) => Promise<void>;
  readonly host: () => Promise<OrgSignInHost>;
  /** The Phi binary P3's settings name, if any. */
  readonly configuredPhiBinary: () => Promise<string | undefined>;
  readonly phiInstallScript: string | undefined;
  /** Point P3's Phi provider at an absolute path when `phi` is not on PATH. */
  readonly setPhiBinaryPath: (path: string) => Promise<void>;
  readonly upsertMcpServer: (server: {
    readonly name: string;
    readonly url: string;
  }) => Promise<void>;
  /**
   * Make a new organization default P3's default for new threads, replacing the defaults that
   * still name `previousModel`, the one applied before (`null` when unknown).
   */
  readonly setDefaultModel: (
    instanceId: string,
    model: string,
    previousModel: string | null,
  ) => Promise<void>;
  /** exowatt: switch on next-prompt suggestions; signed-in people get them on by default. */
  readonly enablePromptSuggestions?: () => Promise<void>;
  readonly randomId: () => string;
  readonly log: (message: string, detail?: Record<string, unknown>) => void;
  /** exowatt: the organization's policy changed; `null` reverts to `BUILT_IN_ORG_POLICY`. */
  readonly setPolicy?: (policy: OrgProviderPolicy | null) => Promise<void>;
  /** Tests shorten the server's poll interval. */
  readonly pollIntervalMs?: (serverSeconds: number) => number;
  /** How long the one-click browser sign-in waits for the browser; tests shorten it. */
  readonly browserTimeoutMs?: number;
}

const DAY_SECONDS = 86_400;
const RETRY_AFTER_FAILURE_MS = 15 * 60 * 1000;
const BROWSER_TIMEOUT_MS = 5 * 60 * 1000;

/** What P3 says for each `error` the sign-in server sends the browser back with. */
const LOOPBACK_ERRORS: Readonly<Record<string, string>> = {
  access_denied: "The sign-in was denied.",
  temporarily_unavailable: "P3 Cloud is busy. Try again in a moment.",
};
const SIGNED_OUT_MESSAGE = "Your sign-in ended. Sign in again.";

/** The device flow: the person approves a code in the browser while P3 polls. */
interface CodeFlow {
  readonly kind: "code";
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verifyUrl: string;
  readonly expiresAt: number;
  intervalMs: number;
}

/** exowatt: the one-click flow: the browser comes back to `listener` on this machine. */
interface BrowserFlow {
  readonly kind: "browser";
  /** The authorize URL the browser opens. */
  readonly verifyUrl: string;
  readonly expiresAt: number;
  readonly deviceId: string;
  readonly listener: LoopbackListener;
  /** The code device/start began too, for "Use a code instead". */
  readonly code: CodeFlow;
}

type Flow = CodeFlow | BrowserFlow;

// The client renders it as an image source, so only an absolute https URL passes.
const httpsUrlOrNull = (value: string | null | undefined) =>
  value && URL.canParse(value) && new URL(value).protocol === "https:" ? value : null;

const describe = (cause: unknown) =>
  cause instanceof Error && cause.message.length > 0 ? cause.message : String(cause);

export class OrgSignInController {
  private stored: StoredOrgSignIn | null = null;
  private phase: OrgSignInStatus["phase"];
  private flow: Flow | null = null;
  private progress: string | null = null;
  private error: string | null = null;
  /** The code flow's next poll, or the browser flow's timeout. */
  private flowTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<(status: OrgSignInStatus) => void>();
  private disposed = false;
  /** Credential variables for Phi sessions; null until read from the keychain or secrets. */
  private credentialEnvironment: Record<string, string> | null = null;
  /** exowatt: the OTel variables for Phi sessions; null until read from the keychain or secrets. */
  private telemetryEnvironment: Record<string, string> | null = null;
  /** Bumped whenever a sync or sign-out sets `telemetryEnvironment`, so a slower read never wins. */
  private telemetryGeneration = 0;

  private readonly deps: OrgSignInControllerDeps;

  constructor(deps: OrgSignInControllerDeps) {
    this.deps = deps;
    this.phase = deps.connectUrl === null ? "unavailable" : "signed-out";
  }

  /** Read the stored sign-in and, when there is one, re-bootstrap in the background. */
  async init(): Promise<void> {
    if (this.deps.connectUrl === null) return;
    const raw = await this.deps.load().catch((cause) => {
      this.deps.log("Org sign-in: could not read the stored sign-in", { cause: describe(cause) });
      return null;
    });
    let stored: StoredOrgSignIn | null = null;
    try {
      stored = raw === null ? null : (JSON.parse(raw) as StoredOrgSignIn);
    } catch {
      stored = null;
    }
    // A sign-in made against another server (the policy changed) does not count here.
    this.stored = stored?.connectUrl === this.deps.connectUrl ? stored : null;
    await this.publishPolicy();
    if (this.stored?.token) {
      this.phase = this.stored.status ?? "setting-up";
      this.scheduleRefresh(0);
    }
    this.emit();
  }

  status(): OrgSignInStatus {
    const stored = this.stored;
    return {
      phase: this.phase,
      organization: this.deps.organization,
      userCode: this.flow?.kind === "code" ? this.flow.userCode : null,
      verifyUrl: this.flow?.verifyUrl ?? null,
      expiresAt: this.flow ? new Date(this.flow.expiresAt).toISOString() : null,
      ...(this.flow === null ? {} : { flow: this.flow.kind }),
      person: stored?.token ? stored.person : null,
      tier: stored?.token ? stored.tier : null,
      modelCount: stored?.token ? (stored.modelCount ?? null) : null,
      message: stored?.token ? stored.message : null,
      progress: this.progress,
      error: this.error,
      lastSyncedAt: stored?.token ? stored.lastSyncedAt : null,
      defaultModel:
        stored?.token && stored.appliedDefaultModel
          ? {
              instanceId: ProviderInstanceId.make(stored.appliedDefaultInstanceId ?? "phi"),
              model: stored.appliedDefaultModel,
            }
          : null,
    };
  }

  /**
   * The variables the organization's credentials give every Phi session P3 starts, for example
   * `TYPESAFE_API_KEY`. Empty when signed out.
   */
  async phiEnvironment(): Promise<Readonly<Record<string, string>>> {
    // exowatt: phi's canonical identity for spend attribution, so telemetry is not split across
    // git emails. Signed in only; a PHI_USER_EMAIL the person set wins (orgCredentialOverlay).
    const email = this.stored?.token ? this.stored.person?.email?.trim() : undefined;
    const identity: Record<string, string> = email ? { [PHI_USER_EMAIL_ENV]: email } : {};
    const telemetry = await this.phiTelemetryEnvironment();
    const credentials = this.stored?.token ? (this.stored.credentials ?? []) : [];
    if (credentials.length === 0) return { ...identity, ...telemetry };
    if (this.credentialEnvironment === null) {
      const host = await this.deps.host();
      const environment: Record<string, string> = {};
      for (const credential of credentials) {
        const value = await readCredential(host, credential.id).catch(() => null);
        if (value !== null) environment[credential.env] = value;
      }
      this.credentialEnvironment = environment;
    }
    return { ...identity, ...telemetry, ...this.credentialEnvironment };
  }

  /** exowatt: the org's OTel variables; empty when signed out or when P3 Cloud sends none. */
  private async phiTelemetryEnvironment(): Promise<Record<string, string>> {
    const telemetry = this.stored?.token ? this.stored.telemetry : null;
    if (!telemetry) return {};
    if (this.telemetryEnvironment === null) {
      const generation = this.telemetryGeneration;
      let headers: string | null = null;
      if (telemetry.headersSha256 !== null) {
        const host = await this.deps.host();
        headers = await readTelemetryHeaders(host).catch(() => null);
        // A sync or sign-out changed the settings during the read: start over with the new ones.
        if (generation !== this.telemetryGeneration) return this.phiTelemetryEnvironment();
        // Without its headers the endpoint refuses every export: set nothing.
        if (headers === null || sha256Hex(headers) !== telemetry.headersSha256) return {};
      }
      const environment = orgTelemetryVariables({
        endpoint: telemetry.endpoint,
        protocol: telemetry.protocol,
        headers,
      });
      this.telemetryEnvironment = environment;
    }
    return this.telemetryEnvironment;
  }

  subscribe(listener: (status: OrgSignInStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Start signing in. With `loopback` and a sign-in server that offers it, the browser comes
   * straight back to this machine; otherwise, or when this machine cannot listen, the person
   * approves a code. Without `loopback` during a browser sign-in: "Use a code instead".
   */
  start(input: OrgSignInStartInput = {}): Promise<OrgSignInStatus> {
    return this.serial(async () => {
      const connectUrl = this.requireConnectUrl();
      const previous = this.flow;
      this.stopPolling();
      this.error = null;
      let code =
        input.loopback !== true &&
        previous?.kind === "browser" &&
        Date.now() < previous.code.expiresAt
          ? previous.code
          : null;
      let browser: BrowserFlow | null = null;
      if (code === null) {
        const started = await startDeviceFlow(connectUrl, this.deps.deviceName);
        code = {
          kind: "code",
          deviceCode: started.device_code,
          userCode: started.user_code,
          verifyUrl: started.verify_url,
          expiresAt: Date.now() + started.expires_in * 1000,
          intervalMs: this.intervalMs(started.interval),
        };
        const authorizeUrl =
          input.loopback === true ? usableAuthorizeUrl(started.authorize_url, connectUrl) : null;
        if (authorizeUrl !== null) browser = await this.openBrowserFlow(authorizeUrl, code);
      }
      this.flow = browser ?? code;
      this.phase = "waiting";
      this.scheduleFlowTimer();
      this.emit();
      return this.status();
    });
  }

  cancel(): Promise<OrgSignInStatus> {
    return this.serial(async () => {
      this.stopPolling();
      if (this.phase === "waiting") this.phase = "signed-out";
      this.emit();
      return this.status();
    });
  }

  refresh(): Promise<OrgSignInStatus> {
    return this.serial(async () => {
      this.requireConnectUrl();
      if (this.stored?.token) await this.sync();
      return this.status();
    });
  }

  signOut(): Promise<OrgSignInStatus> {
    return this.serial(async () => {
      const connectUrl = this.requireConnectUrl();
      this.stopPolling();
      const stored = this.stored;
      if (stored?.token) {
        // Best effort: an unreachable server must not keep the key on this machine.
        await signOutRemote(connectUrl, stored.token, stored.deviceId).catch((cause) =>
          this.deps.log("Org sign-in: the server did not confirm sign-out", {
            cause: describe(cause),
          }),
        );
      }
      await this.signOutLocally(null);
      return this.status();
    });
  }

  dispose(): void {
    this.disposed = true;
    this.stopPolling();
    if (this.refreshTimer !== null) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    this.listeners.clear();
  }

  private requireConnectUrl(): string {
    if (this.deps.connectUrl === null) {
      throw new Error("This P3 has no organization to sign in to.");
    }
    return this.deps.connectUrl;
  }

  private intervalMs(serverSeconds: number): number {
    return this.deps.pollIntervalMs?.(serverSeconds) ?? Math.max(1, serverSeconds) * 1000;
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private emit(): void {
    const status = this.status();
    for (const listener of this.listeners) listener(status);
  }

  private stopPolling(): void {
    if (this.flowTimer !== null) clearTimeout(this.flowTimer);
    this.flowTimer = null;
    if (this.flow?.kind === "browser") this.flow.listener.close();
    this.flow = null;
  }

  private scheduleFlowTimer(): void {
    const flow = this.flow;
    if (flow === null || this.disposed) return;
    this.flowTimer = setTimeout(
      () => {
        this.flowTimer = null;
        void this.serial(() =>
          flow.kind === "code" ? this.pollOnce(flow) : this.expireBrowserFlow(flow),
        );
      },
      flow.kind === "code" ? flow.intervalMs : Math.max(0, flow.expiresAt - Date.now()),
    );
  }

  /** The browser flow, or null (the code flow then) when this machine cannot listen. */
  private async openBrowserFlow(authorizeUrl: URL, code: CodeFlow): Promise<BrowserFlow | null> {
    const deviceId = this.stored?.deviceId ?? this.deps.randomId();
    let flow: BrowserFlow | null = null;
    try {
      const listener = await openLoopbackListener({
        authorizeUrl,
        deviceName: this.deps.deviceName,
        deviceId,
        onCallback: (callback) => this.finishBrowserFlow(flow, callback),
      });
      flow = {
        kind: "browser",
        verifyUrl: listener.authorizeUrl,
        expiresAt: Date.now() + (this.deps.browserTimeoutMs ?? BROWSER_TIMEOUT_MS),
        deviceId,
        listener,
        code,
      };
      return flow;
    } catch (cause) {
      this.deps.log("Org sign-in: could not listen for the browser, using a code", {
        cause: describe(cause),
      });
      return null;
    }
  }

  private async expireBrowserFlow(flow: BrowserFlow): Promise<void> {
    if (this.flow !== flow) return;
    this.endFlow("Signing in took too long. Try again, or use a code instead.");
  }

  /**
   * The browser came back: trade its code for a token, then set up. Outside the serial queue,
   * so Cancel still works while the exchange waits out a `slow_down`; the outcome is the tab's page.
   */
  private async finishBrowserFlow(
    flow: BrowserFlow | null,
    callback: LoopbackCallback,
  ): Promise<LoopbackOutcome> {
    const current = () => flow !== null && this.flow === flow;
    const cancelled = { ok: false, message: "This sign-in was cancelled. Start again in P3 Code." };
    const fail = (error: string) =>
      this.serial(async () => {
        if (!current()) return cancelled;
        this.endFlow(error);
        return { ok: false, message: `${error} Go back to P3 Code to try again.` };
      });
    if (flow === null || !current()) return cancelled;
    if (callback.kind === "error") {
      // `error_description` is the sign-in server's untrusted text: logged, never shown.
      this.deps.log("Org sign-in: the browser came back with an error", {
        error: callback.error,
        description: callback.description,
      });
      return fail(LOOPBACK_ERRORS[callback.error] ?? "The sign-in did not finish.");
    }
    const connectUrl = this.requireConnectUrl();
    // A `slow_down` leaves the code unused; it lives 120 s.
    const deadline = Date.now() + 90_000;
    let token: string | null = null;
    while (token === null) {
      let polled;
      try {
        polled = await exchangeAuthorizationCode(connectUrl, {
          code: callback.code,
          codeVerifier: flow.listener.codeVerifier,
          redirectUri: flow.listener.redirectUri,
        });
      } catch (cause) {
        this.deps.log("Org sign-in: the browser's code was not accepted", {
          cause: describe(cause),
        });
        return fail(
          cause instanceof ConnectHttpError && cause.message === "invalid_grant"
            ? "The sign-in expired or was already used."
            : "P3 Cloud could not finish signing in.",
        );
      }
      if (polled.status === "approved" && polled.token) token = polled.token;
      else if (polled.status !== "slow_down" || Date.now() > deadline) {
        return fail(
          polled.status === "denied" ? "The sign-in was denied." : "The sign-in did not finish.",
        );
      } else {
        await new Promise((resolve) => setTimeout(resolve, flow.code.intervalMs));
        if (!current()) return cancelled;
      }
    }
    const signedIn = await this.serial(async () => {
      if (!current()) return false;
      this.stopPolling();
      await this.beginSession(connectUrl, token, flow.deviceId);
      return true;
    });
    if (!signedIn) return cancelled;
    void this.serial(() => this.sync()).catch((cause) =>
      this.deps.log("Org sign-in: setup failed", { cause: describe(cause) }),
    );
    return { ok: true, message: "You can close this tab." };
  }

  /** Keep the token a finished sign-in brought, then set this machine up. */
  private async beginSession(connectUrl: string, token: string, deviceId: string): Promise<void> {
    this.stored = {
      connectUrl,
      deviceId,
      token,
      person: null,
      tier: null,
      status: null,
      message: null,
      provider: this.stored?.provider ?? null,
      keySha256: this.stored?.keySha256 ?? null,
      credentials: this.stored?.credentials ?? [],
      modelCount: null,
      wroteHubConfig: false,
      lastSyncedAt: null,
      ...(this.stored?.appliedDefaultModel === undefined
        ? {}
        : { appliedDefaultModel: this.stored.appliedDefaultModel }),
      ...(this.stored?.appliedDefaultInstanceId === undefined
        ? {}
        : { appliedDefaultInstanceId: this.stored.appliedDefaultInstanceId }),
      ...(this.stored?.enabledPromptSuggestions === true ? { enabledPromptSuggestions: true } : {}),
    };
    await this.persist();
    this.phase = "setting-up";
    this.emit();
  }

  private async pollOnce(flow: CodeFlow): Promise<void> {
    if (this.flow !== flow) return;
    const connectUrl = this.requireConnectUrl();
    if (Date.now() > flow.expiresAt) return this.endFlow("The code expired. Sign in again.");
    let polled;
    try {
      polled = await pollDeviceFlow(connectUrl, flow.deviceCode);
    } catch (cause) {
      // A blip while the person is in their browser: keep trying until the code expires.
      this.deps.log("Org sign-in: poll failed", { cause: describe(cause) });
      return this.scheduleFlowTimer();
    }
    if (polled.status === "pending") return this.scheduleFlowTimer();
    if (polled.status === "slow_down") {
      flow.intervalMs += 5000;
      return this.scheduleFlowTimer();
    }
    if (polled.status === "denied") return this.endFlow("The sign-in was denied.");
    if (polled.status !== "approved" || !polled.token) {
      return this.endFlow("The code expired. Sign in again.");
    }
    this.stopPolling();
    await this.beginSession(
      connectUrl,
      polled.token,
      this.stored?.deviceId ?? this.deps.randomId(),
    );
    await this.sync();
  }

  private endFlow(error: string): void {
    this.stopPolling();
    this.phase = "signed-out";
    this.error = error;
    this.emit();
  }

  private async persist(): Promise<void> {
    await this.deps.save(this.stored === null ? null : JSON.stringify(this.stored));
  }

  /** Tell the server which policy applies: the stored cloud policy while signed in. */
  private async publishPolicy(): Promise<void> {
    const policy = this.stored?.token ? normalizeOrgPolicy(this.stored.policy) : null;
    await this.deps.setPolicy?.(policy).catch((cause) =>
      this.deps.log("Org sign-in: could not apply the organization's policy", {
        cause: describe(cause),
      }),
    );
  }

  private setProgress(progress: string | null): void {
    this.progress = progress;
    this.emit();
  }

  /** Fetch this machine's setup and apply it. Runs inside `serial`. */
  private async sync(): Promise<void> {
    const connectUrl = this.requireConnectUrl();
    const stored = this.stored;
    if (!stored?.token) return;
    const firstSync = stored.status === null;
    try {
      const host = await this.deps.host();
      const localKey =
        stored.provider === null ? null : await readLocalGatewayKey(host, stored.provider);
      const localCredentials = new Map<string, string>();
      for (const credential of stored.credentials ?? []) {
        const value = await readCredential(host, credential.id);
        if (value !== null) localCredentials.set(credential.id, value);
      }
      // Read even without a recorded hash: a write whose bookkeeping was lost must still go.
      const localTelemetryHeaders = await readTelemetryHeaders(host);
      let bootstrap: Bootstrap;
      try {
        if (firstSync) this.setProgress("Getting your setup…");
        bootstrap = await fetchBootstrap(connectUrl, stored.token, {
          deviceId: stored.deviceId,
          deviceName: this.deps.deviceName,
          keySha256: localKey === null ? null : sha256Hex(localKey),
          credentialSha256: Object.fromEntries(
            [...localCredentials].map(([id, value]) => [id, sha256Hex(value)]),
          ),
          telemetryHeadersSha256:
            localTelemetryHeaders === null ? null : sha256Hex(localTelemetryHeaders),
        });
      } catch (cause) {
        if (cause instanceof ConnectHttpError && cause.status === 401) {
          await this.signOutLocally(SIGNED_OUT_MESSAGE);
          return;
        }
        throw cause;
      }
      const featuredModels = bootstrap.policy?.phi_models?.featured;
      if (featuredModels != null && decodeFeaturedModels(featuredModels) === null) {
        this.deps.log("Org sign-in: ignored malformed featured Phi models");
      }
      const problems = await this.apply(
        host,
        stored,
        bootstrap,
        localKey,
        localCredentials,
        localTelemetryHeaders,
        firstSync,
      );
      this.error = problems.length === 0 ? null : problems.join(" ");
      this.phase = this.stored?.status ?? "setting-up";
      const seconds = bootstrap.refresh_after_seconds ?? DAY_SECONDS;
      this.scheduleRefresh(Math.min(Math.max(seconds, 3600), 7 * DAY_SECONDS) * 1000);
    } catch (cause) {
      this.error = `Could not finish setting up: ${describe(cause)}`;
      this.scheduleRefresh(RETRY_AFTER_FAILURE_MS);
    } finally {
      this.progress = null;
      this.emit();
    }
  }

  private async apply(
    host: OrgSignInHost,
    stored: StoredOrgSignIn,
    bootstrap: Bootstrap,
    localKey: string | null,
    localCredentials: ReadonlyMap<string, string>,
    localTelemetryHeaders: string | null,
    firstSync: boolean,
  ): Promise<string[]> {
    const problems: string[] = [];
    const token = stored.token as string;
    const step = (label: string) => {
      if (firstSync) this.setProgress(label);
    };

    step("Setting up Phi…");
    let phi: { readonly binary: string; readonly onPath: boolean } | null = null;
    try {
      phi = await ensurePhi(
        host,
        await this.deps.configuredPhiBinary(),
        this.deps.phiInstallScript,
      );
      if (!phi.onPath) await this.deps.setPhiBinaryPath(phi.binary);
    } catch (cause) {
      problems.push(describe(cause));
    }

    let provider = stored.provider;
    let keySha256 = stored.keySha256;
    let appliedDefaultModel = stored.appliedDefaultModel;
    let appliedDefaultInstanceId = stored.appliedDefaultInstanceId;
    const gateway = bootstrap.status === "ready" ? bootstrap.gateway : null;
    if (gateway) {
      step("Saving your model key…");
      try {
        if (provider !== null && provider !== gateway.provider) {
          await removeGatewayKey(host, provider, keySha256);
          keySha256 = null;
        }
        provider = gateway.provider;
        let keptOwnKey = false;
        if (gateway.api_key) {
          keptOwnKey = await saveGatewayKey(host, provider, gateway.api_key, keySha256);
          keySha256 = sha256Hex(gateway.api_key);
        } else if (localKey !== null && stored.provider === provider) {
          keySha256 = sha256Hex(localKey);
          keptOwnKey = await repairGatewayKeyRef(host, provider, localKey, keySha256);
        } else {
          problems.push("The server did not send a model key for this computer.");
        }
        if (keptOwnKey) {
          this.deps.log("Org sign-in: kept the existing key in phi's auth.json", { provider });
        }
        // exowatt: a managed default: only a new one from P3 Cloud moves it, so a person's own
        // later pick stays. An old stored sign-in has no record and takes the current one once.
        // A default the person set (personal-default) never moves: `orgDefaultModelPatch`.
        const defaults = bootstrap.defaults ? resolveDefaultModel(bootstrap.defaults) : null;
        if (defaults !== null && defaults.p3.model !== appliedDefaultModel) {
          const previous = appliedDefaultModel ?? null;
          await this.deps.setDefaultModel(defaults.p3.instanceId, defaults.p3.model, previous);
          await ensurePhiDefaultModel(
            host,
            defaults.phi,
            previous === null
              ? null
              : resolveDefaultModel({ provider: "phi", model: previous }).phi,
          );
          appliedDefaultModel = defaults.p3.model;
        }
        if (defaults !== null) appliedDefaultInstanceId = defaults.p3.instanceId;
      } catch (cause) {
        problems.push(describe(cause));
      }
    }

    // exowatt: once per machine, so a person's own "off" stays.
    let enabledPromptSuggestions = stored.enabledPromptSuggestions;
    if (
      bootstrap.status === "ready" &&
      enabledPromptSuggestions !== true &&
      this.deps.enablePromptSuggestions
    ) {
      try {
        await this.deps.enablePromptSuggestions();
        enabledPromptSuggestions = true;
      } catch (cause) {
        problems.push(`Could not turn on prompt suggestions: ${describe(cause)}`);
      }
    }

    const credentials = await this.applyCredentials(
      host,
      stored.credentials ?? [],
      bootstrap.status === "ready" ? (bootstrap.credentials ?? []) : [],
      localCredentials,
      problems,
    );

    const telemetry = await this.applyTelemetry(
      host,
      stored.telemetry ?? null,
      bootstrap.status === "ready" ? (bootstrap.telemetry ?? null) : null,
      localTelemetryHeaders,
      problems,
    );

    let wroteHubConfig = stored.wroteHubConfig;
    if (bootstrap.hub_url) {
      try {
        wroteHubConfig = await ensureHubLogin(host, {
          hubUrl: bootstrap.hub_url,
          token,
          handle: bootstrap.person.handle ?? null,
          email: bootstrap.person.email,
        });
      } catch (cause) {
        problems.push(describe(cause));
      }
    }

    const bundles = bootstrap.bundles ?? [];
    if (phi !== null && bundles.length > 0) {
      step("Installing skills and models…");
      try {
        const missing = await installBundles(host, phi.binary, bundles);
        if (missing.length > 0) problems.push(`Could not install ${missing.join(", ")}.`);
      } catch (cause) {
        problems.push(describe(cause));
      }
    }

    // After the bundles: a gateway model bundle may already define these models better.
    if (gateway?.base_url && gateway.models) {
      try {
        await ensureGatewayProvider(host, {
          provider: gateway.provider,
          name: `${this.deps.organization ?? gateway.provider} Gateway`,
          baseUrl: gateway.base_url,
          models: gateway.models,
        });
      } catch (cause) {
        problems.push(`Could not add your models to Phi: ${describe(cause)}`);
      }
    }

    // exowatt: after the gateway models exist, so the picker's and default efforts reach Phi.
    const policy = orgPolicyFromBootstrap(bootstrap.policy);
    try {
      await ensureModelPickerReasoning(
        host,
        policy?.modelPicker ?? null,
        bootstrapDefaultEfforts(bootstrap.policy),
      );
    } catch (cause) {
      problems.push(`Could not set up effort levels in Phi: ${describe(cause)}`);
    }

    const servers = bootstrap.mcp_servers ?? [];
    if (servers.length > 0) step("Adding tools…");
    for (const server of servers) {
      if (!isValidMcpServer(server)) continue;
      try {
        await this.deps.upsertMcpServer({ name: server.name, url: server.url });
      } catch (cause) {
        problems.push(`Could not add ${server.name}: ${describe(cause)}`);
      }
    }

    this.stored = {
      ...stored,
      person: {
        email: bootstrap.person.email,
        displayName: bootstrap.person.display_name || bootstrap.person.email,
        avatarUrl: httpsUrlOrNull(bootstrap.person.avatar_url),
      },
      tier: bootstrap.tier ?? null,
      status: bootstrap.status === "ready" ? "ready" : "pending-approval",
      message: bootstrap.message ?? null,
      provider,
      keySha256,
      credentials,
      telemetry,
      modelCount: gateway?.models ? gateway.models.length : null,
      wroteHubConfig,
      lastSyncedAt: new Date().toISOString(),
      policy,
      ...(appliedDefaultModel === undefined ? {} : { appliedDefaultModel }),
      ...(appliedDefaultInstanceId === undefined ? {} : { appliedDefaultInstanceId }),
      ...(enabledPromptSuggestions === true ? { enabledPromptSuggestions } : {}),
    };
    await this.persist();
    await this.publishPolicy();
    return problems;
  }

  /**
   * Keep what the server sends: a new value, or the one this machine holds when its hash
   * matches. Credentials the server no longer sends come off this machine.
   */
  private async applyCredentials(
    host: OrgSignInHost,
    previous: ReadonlyArray<StoredCredential>,
    incoming: NonNullable<Bootstrap["credentials"]>,
    local: ReadonlyMap<string, string>,
    problems: string[],
  ): Promise<ReadonlyArray<StoredCredential>> {
    const kept: StoredCredential[] = [];
    const environment: Record<string, string> = {};
    for (const credential of incoming) {
      if (!isValidCredential(credential) || kept.some((entry) => entry.id === credential.id)) {
        continue;
      }
      try {
        let value = local.get(credential.id) ?? null;
        if (credential.api_key) {
          if (credential.api_key !== value)
            await saveCredential(host, credential.id, credential.api_key);
          value = credential.api_key;
        } else if (
          value === null ||
          (credential.sha256 && sha256Hex(value) !== credential.sha256)
        ) {
          problems.push(`The server did not send the key for ${credential.id}.`);
          continue;
        }
        kept.push({ id: credential.id, env: credential.env, sha256: sha256Hex(value) });
        environment[credential.env] = value;
      } catch (cause) {
        problems.push(describe(cause));
      }
    }
    for (const credential of previous) {
      if (kept.some((entry) => entry.id === credential.id)) continue;
      await removeCredential(host, credential.id).catch((cause) =>
        problems.push(`Could not remove the key for ${credential.id}: ${describe(cause)}`),
      );
    }
    this.credentialEnvironment = environment;
    return kept;
  }

  /**
   * exowatt: keep the org's OTel settings P3 Cloud sends; the headers are a secret, saved like a
   * credential and re-sent only when this machine's copy is out of date. Anything else (disabled,
   * pending, an older server, a bad value) takes them off this machine.
   */
  private async applyTelemetry(
    host: OrgSignInHost,
    previous: StoredTelemetry | null,
    incoming: Bootstrap["telemetry"] | null,
    localHeaders: string | null,
    problems: string[],
  ): Promise<StoredTelemetry | null> {
    // Always delete the slot (a no-op when empty), so a half-done save or an earlier failed
    // removal is retried on every sync and at sign-out rather than relying on bookkeeping.
    const clear = async (): Promise<null> => {
      await removeTelemetryHeaders(host).catch((cause) =>
        problems.push(`Could not remove the telemetry headers: ${describe(cause)}`),
      );
      this.telemetryEnvironment = {};
      this.telemetryGeneration += 1;
      return null;
    };
    if (!incoming?.enabled) return clear();
    const endpoint = incoming.endpoint?.trim() ?? "";
    const protocol = incoming.protocol?.trim() || null;
    if (
      !URL.canParse(endpoint) ||
      new URL(endpoint).protocol !== "https:" ||
      (protocol !== null && !OTLP_PROTOCOLS.has(protocol))
    ) {
      problems.push("The server sent unusable telemetry settings.");
      return clear();
    }
    let headers: string | null = null;
    if (incoming.headers_sha256) {
      try {
        if (incoming.headers) {
          if (!OTLP_HEADERS.test(incoming.headers)) {
            throw new Error("The server sent unusable telemetry headers.");
          }
          if (incoming.headers !== localHeaders) await saveTelemetryHeaders(host, incoming.headers);
          headers = incoming.headers;
        } else if (localHeaders !== null && sha256Hex(localHeaders) === incoming.headers_sha256) {
          headers = localHeaders;
        } else {
          throw new Error("The server did not send the telemetry headers.");
        }
      } catch (cause) {
        problems.push(describe(cause));
        return clear();
      }
    } else if (previous?.headersSha256 || localHeaders !== null) {
      await removeTelemetryHeaders(host).catch((cause) =>
        problems.push(`Could not remove the telemetry headers: ${describe(cause)}`),
      );
    }
    const telemetry: OrgTelemetry = { endpoint, protocol, headers };
    this.telemetryEnvironment = orgTelemetryVariables(telemetry);
    this.telemetryGeneration += 1;
    return { endpoint, protocol, headersSha256: headers === null ? null : sha256Hex(headers) };
  }

  /** Take the key and hub login off this machine; keep the device id for the next sign-in. */
  private async signOutLocally(error: string | null): Promise<void> {
    const stored = this.stored;
    if (this.refreshTimer !== null) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    if (stored !== null) {
      try {
        const host = await this.deps.host();
        if (stored.provider !== null)
          await removeGatewayKey(host, stored.provider, stored.keySha256);
        for (const credential of stored.credentials ?? []) {
          await removeCredential(host, credential.id);
        }
        await removeTelemetryHeaders(host);
        if (stored.token && stored.wroteHubConfig) await removeHubLogin(host, stored.token);
      } catch (cause) {
        this.deps.log("Org sign-in: could not remove local credentials", {
          cause: describe(cause),
        });
      }
      this.stored = {
        ...stored,
        token: null,
        person: null,
        tier: null,
        status: null,
        message: null,
        provider: null,
        keySha256: null,
        credentials: [],
        telemetry: null,
        modelCount: null,
        wroteHubConfig: false,
        lastSyncedAt: null,
        policy: null,
      };
      await this.persist();
    }
    await this.publishPolicy();
    this.credentialEnvironment = null;
    this.telemetryEnvironment = null;
    this.telemetryGeneration += 1;
    this.phase = "signed-out";
    this.error = error;
    this.emit();
  }

  private scheduleRefresh(delayMs: number): void {
    if (this.refreshTimer !== null) clearTimeout(this.refreshTimer);
    if (this.disposed) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.serial(() => this.sync());
    }, delayMs);
    // A pending daily refresh must not keep a test or a CLI process alive.
    this.refreshTimer.unref?.();
  }
}
