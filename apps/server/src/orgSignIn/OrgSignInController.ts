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
  type OrgSignInPerson,
  type OrgSignInStatus,
} from "@t3tools/contracts";

import {
  type Bootstrap,
  ConnectHttpError,
  decodeModelPicker,
  ensureGatewayProvider,
  ensureModelPickerReasoning,
  ensureHubLogin,
  ensurePhi,
  ensurePhiDefaultModel,
  fetchBootstrap,
  installBundles,
  isValidCredential,
  isValidMcpServer,
  type OrgSignInHost,
  pollDeviceFlow,
  readCredential,
  readLocalGatewayKey,
  removeCredential,
  removeGatewayKey,
  removeHubLogin,
  repairGatewayKeyRef,
  resolveDefaultModel,
  saveCredential,
  saveGatewayKey,
  sha256Hex,
  signOutRemote,
  startDeviceFlow,
} from "./orgSignInMachine.ts";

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

/** The bootstrap's policy as P3 keeps it; `null` when the server sent none. */
export function orgPolicyFromBootstrap(policy: Bootstrap["policy"]): OrgProviderPolicy | null {
  if (policy == null) return null;
  const phiModels = policyEntries(policy.phi_models?.allowed);
  const picker = decodeModelPicker(policy.model_picker);
  // Only models the policy allows: every one when it limits none.
  const pickerModels = (picker?.models ?? []).filter(
    (model) => phiModels.length === 0 || phiModels.includes(model.slug),
  );
  return {
    providers: policyEntries(["phi", ...(policy.providers?.allowed ?? [])]),
    // An empty list never locks someone out of every model.
    phiModels: phiModels.length === 0 ? null : phiModels,
    defaultModel: policy.default_model?.trim() || null,
    fingerprint: policy.fingerprint?.trim() || null,
    modelPicker:
      picker === null || pickerModels.length === 0
        ? null
        : { efforts: picker.efforts, models: pickerModels },
  };
}

/** A kept policy in today's shape: sign-ins stored before the simple picker lack its key. */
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

interface StoredCredential {
  readonly id: string;
  readonly env: string;
  readonly sha256: string;
}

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
  /** Set P3's default model unless the person already picked one. */
  readonly setDefaultModel: (instanceId: string, model: string) => Promise<void>;
  readonly randomId: () => string;
  readonly log: (message: string, detail?: Record<string, unknown>) => void;
  /** exowatt: the organization's policy changed; `null` reverts to `BUILT_IN_ORG_POLICY`. */
  readonly setPolicy?: (policy: OrgProviderPolicy | null) => Promise<void>;
  /** Tests shorten the server's poll interval. */
  readonly pollIntervalMs?: (serverSeconds: number) => number;
}

const DAY_SECONDS = 86_400;
const RETRY_AFTER_FAILURE_MS = 15 * 60 * 1000;
const SIGNED_OUT_MESSAGE = "Your sign-in ended. Sign in again.";

interface Flow {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verifyUrl: string;
  readonly expiresAt: number;
  intervalMs: number;
}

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
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<(status: OrgSignInStatus) => void>();
  private disposed = false;
  /** Credential variables for Phi sessions; null until read from the keychain or secrets. */
  private credentialEnvironment: Record<string, string> | null = null;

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
      userCode: this.flow?.userCode ?? null,
      verifyUrl: this.flow?.verifyUrl ?? null,
      expiresAt: this.flow ? new Date(this.flow.expiresAt).toISOString() : null,
      person: stored?.token ? stored.person : null,
      tier: stored?.token ? stored.tier : null,
      modelCount: stored?.token ? (stored.modelCount ?? null) : null,
      message: stored?.token ? stored.message : null,
      progress: this.progress,
      error: this.error,
      lastSyncedAt: stored?.token ? stored.lastSyncedAt : null,
    };
  }

  /**
   * The variables the organization's credentials give every Phi session P3 starts, for example
   * `TYPESAFE_API_KEY`. Empty when signed out.
   */
  async phiEnvironment(): Promise<Readonly<Record<string, string>>> {
    const credentials = this.stored?.token ? (this.stored.credentials ?? []) : [];
    if (credentials.length === 0) return {};
    if (this.credentialEnvironment === null) {
      const host = await this.deps.host();
      const environment: Record<string, string> = {};
      for (const credential of credentials) {
        const value = await readCredential(host, credential.id).catch(() => null);
        if (value !== null) environment[credential.env] = value;
      }
      this.credentialEnvironment = environment;
    }
    return this.credentialEnvironment;
  }

  subscribe(listener: (status: OrgSignInStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  start(): Promise<OrgSignInStatus> {
    return this.serial(async () => {
      const connectUrl = this.requireConnectUrl();
      this.stopPolling();
      this.error = null;
      const started = await startDeviceFlow(connectUrl, this.deps.deviceName);
      this.flow = {
        deviceCode: started.device_code,
        userCode: started.user_code,
        verifyUrl: started.verify_url,
        expiresAt: Date.now() + started.expires_in * 1000,
        intervalMs: this.intervalMs(started.interval),
      };
      this.phase = "waiting";
      this.schedulePoll();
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
    if (this.pollTimer !== null) clearTimeout(this.pollTimer);
    this.pollTimer = null;
    this.flow = null;
  }

  private schedulePoll(): void {
    const flow = this.flow;
    if (flow === null || this.disposed) return;
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      void this.serial(() => this.pollOnce(flow));
    }, flow.intervalMs);
  }

  private async pollOnce(flow: Flow): Promise<void> {
    if (this.flow !== flow) return;
    const connectUrl = this.requireConnectUrl();
    if (Date.now() > flow.expiresAt) return this.endFlow("The code expired. Sign in again.");
    let polled;
    try {
      polled = await pollDeviceFlow(connectUrl, flow.deviceCode);
    } catch (cause) {
      // A blip while the person is in their browser: keep trying until the code expires.
      this.deps.log("Org sign-in: poll failed", { cause: describe(cause) });
      return this.schedulePoll();
    }
    if (polled.status === "pending") return this.schedulePoll();
    if (polled.status === "slow_down") {
      flow.intervalMs += 5000;
      return this.schedulePoll();
    }
    if (polled.status === "denied") return this.endFlow("The sign-in was denied.");
    if (polled.status !== "approved" || !polled.token) {
      return this.endFlow("The code expired. Sign in again.");
    }
    this.stopPolling();
    this.stored = {
      connectUrl,
      deviceId: this.stored?.deviceId ?? this.deps.randomId(),
      token: polled.token,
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
    };
    await this.persist();
    this.phase = "setting-up";
    this.emit();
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
        });
      } catch (cause) {
        if (cause instanceof ConnectHttpError && cause.status === 401) {
          await this.signOutLocally(SIGNED_OUT_MESSAGE);
          return;
        }
        throw cause;
      }
      const problems = await this.apply(
        host,
        stored,
        bootstrap,
        localKey,
        localCredentials,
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
        if (bootstrap.defaults) {
          const defaults = resolveDefaultModel(bootstrap.defaults);
          await this.deps.setDefaultModel(defaults.p3.instanceId, defaults.p3.model);
          await ensurePhiDefaultModel(host, defaults.phi.provider, defaults.phi.model);
        }
      } catch (cause) {
        problems.push(describe(cause));
      }
    }

    const credentials = await this.applyCredentials(
      host,
      stored.credentials ?? [],
      bootstrap.status === "ready" ? (bootstrap.credentials ?? []) : [],
      localCredentials,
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

    // exowatt: after the gateway models exist, so the picker's effort levels reach Phi.
    const policy = orgPolicyFromBootstrap(bootstrap.policy);
    if (policy?.modelPicker) {
      try {
        await ensureModelPickerReasoning(host, policy.modelPicker);
      } catch (cause) {
        problems.push(`Could not set up effort levels in Phi: ${describe(cause)}`);
      }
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
      modelCount: gateway?.models ? gateway.models.length : null,
      wroteHubConfig,
      lastSyncedAt: new Date().toISOString(),
      policy,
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
        modelCount: null,
        wroteHubConfig: false,
        lastSyncedAt: null,
        policy: null,
      };
      await this.persist();
    }
    await this.publishPolicy();
    this.credentialEnvironment = null;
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
