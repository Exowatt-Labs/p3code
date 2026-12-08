// exowatt: direct APNs pushes. Registered iPhones get this server's own threads straight from
// APNs, with no relay. Every candidate push goes through `decidePush` (the attention scale) and
// lands in the push log. Off until the APNs key secrets exist: no subscription, no sends.
import {
  awaitingHumanQuestion,
  type EnvironmentId,
  ExowattPushError,
  type ExowattPushDeviceResult,
  type ExowattPushLevel,
  type ExowattPushLogInput,
  type ExowattPushLogResult,
  type ExowattPushRegisterDeviceInput,
  ExowattPushType,
  type ExowattPushUnregisterDeviceInput,
  hasAwaitingHumanHandback,
  type NotifyResult,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  type SetPushLevelInput,
  type SetPushLevelResult,
  type ThreadId,
} from "@t3tools/contracts";
import { projectThreadAwarenessV2 } from "@t3tools/shared/agentAwareness";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import {
  makeAgentAwarenessPublishWorker,
  shouldPublishAgentAwarenessEvent,
} from "../relay/AgentAwarenessRelay.ts";
import { forkParked } from "../serverActivation.ts";
import { type ApnsCredentials, APNS_ORIGINS, deliverApns } from "./apns.ts";
import * as ExowattPushStore from "./ExowattPushStore.ts";
import {
  applyLevelChange,
  DAILY_CAPS,
  decidePush,
  DEFAULT_QUIET_HOURS,
  DEFAULT_TYPE_LEVELS,
  defaultLevelFor,
  EMPTY_PUSH_PREFS,
  formatPushTitle,
  PUSH_LEVEL_NAMES,
  type PushDecision,
  type PushEvent,
  type PushPrefs,
  resolveUserLevel,
} from "./pushPolicy.ts";

/** Secret store entries (`<T3 home>/userdata/secrets/<name>.bin`); all four turn pushes on. */
export const APNS_KEY_SECRET = "exowatt-apns-key";
export const APNS_KEY_ID_SECRET = "exowatt-apns-key-id";
export const APNS_TEAM_ID_SECRET = "exowatt-apns-team-id";
export const APNS_BUNDLE_ID_SECRET = "exowatt-apns-bundle-id";

const HISTORY_WINDOW_MS = 26 * 60 * 60 * 1_000;
// Matches the relay: an old completion or failure re-read after a restart is not news.
const TERMINAL_FRESHNESS_MS = 2 * 60 * 1_000;

export class ExowattPush extends Context.Service<
  ExowattPush,
  {
    readonly registerDevice: (
      input: ExowattPushRegisterDeviceInput,
    ) => Effect.Effect<ExowattPushDeviceResult, ExowattPushError>;
    readonly unregisterDevice: (
      input: ExowattPushUnregisterDeviceInput,
    ) => Effect.Effect<ExowattPushDeviceResult, ExowattPushError>;
    readonly log: (
      input: ExowattPushLogInput,
    ) => Effect.Effect<ExowattPushLogResult, ExowattPushError>;
    /** No change lists every type's level, the overrides and caps. */
    readonly levels: (
      input: SetPushLevelInput,
    ) => Effect.Effect<SetPushLevelResult, ExowattPushError>;
    readonly notify: (input: {
      readonly title: string;
      readonly body: string;
      readonly level?: ExowattPushLevel | undefined;
      readonly threadId: ThreadId | null;
    }) => Effect.Effect<NotifyResult, ExowattPushError>;
    /** Re-read one thread and push its transition, if any. */
    readonly evaluateThread: (threadId: ThreadId) => Effect.Effect<void>;
    readonly drain: Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/exowattPush/ExowattPush") {}

const pushError = (operation: string) => (cause: { readonly message: string }) =>
  new ExowattPushError({ operation, reason: cause.message });

const threadDeepLink = (environmentId: string, threadId: string) =>
  `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;

const epochMs = (value: DateTime.Utc | null | undefined) =>
  value == null ? null : DateTime.toEpochMillis(value);

/** The push a thread's current state calls for, or null when it calls for none. */
function threadPushEvent(input: {
  readonly environmentId: EnvironmentId;
  readonly thread: OrchestrationV2ThreadShell;
  readonly projectTitle: string;
  readonly nowMs: number;
}): PushEvent | null {
  const { thread } = input;
  if (thread.archivedAt != null || thread.deletedAt !== null) return null;
  const state = projectThreadAwarenessV2({
    environmentId: input.environmentId,
    project: { title: input.projectTitle },
    thread,
  });
  if (state === null) return null;
  // Phi handing back with a 🙋 question ends the run "completed", but it is waiting on him.
  const handback = state.phase === "completed" && hasAwaitingHumanHandback(thread);
  const type = handback ? "waiting_for_input" : state.phase;
  if (!Object.hasOwn(DEFAULT_TYPE_LEVELS, type)) return null;
  if (state.phase === "completed" || state.phase === "failed") {
    const completedAt = epochMs(thread.latestRunCompletedAt);
    if (completedAt === null || input.nowMs - completedAt > TERMINAL_FRESHNESS_MS) return null;
  }
  const title = (() => {
    switch (type) {
      case "waiting_for_input":
        return formatPushTitle({ emoji: "🙋", subject: state.threadTitle, action: "reply" });
      case "waiting_for_approval":
        return formatPushTitle({ emoji: "✋", subject: state.threadTitle, action: "approve" });
      case "failed":
        return formatPushTitle({
          emoji: "🔴",
          subject: state.threadTitle,
          changed: "failed",
          action: "check",
        });
      default:
        return formatPushTitle({ emoji: "✅", subject: state.threadTitle, changed: "done" });
    }
  })();
  const detail = (handback ? awaitingHumanQuestion(thread) : null) ?? state.headline;
  return {
    type,
    environmentId: input.environmentId,
    threadId: thread.id,
    projectId: thread.projectId,
    dedupeKey: `${type}:${thread.latestRunId ?? ""}:${thread.pendingRuntimeRequest?.id ?? ""}`,
    title,
    body: `${state.projectTitle}: ${detail}`,
    deepLink: state.deepLink,
  };
}

// Phi's hand-back is a `workspace_state` turn item, which the relay's filter skips.
const isHandbackEvent = (event: OrchestrationV2DomainEvent) =>
  event.type === "turn-item.updated" && event.payload.type === "workspace_state";

export const makeWith = Effect.fn("ExowattPush.makeWith")(function* (options: {
  readonly origins?: typeof APNS_ORIGINS;
}) {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const store = yield* ExowattPushStore.ExowattPushStore;
  const random = yield* SecureRandom.SecureRandom;
  // One decision at a time, so caps and dedupe see every earlier decision.
  const decisionLock = yield* Semaphore.make(1);
  const lastKeyByThread = new Map<ThreadId, string>();

  const readSecret = (name: string) =>
    secrets.get(name).pipe(
      Effect.map(Option.map((bytes) => new TextDecoder().decode(bytes).trim())),
      Effect.map(Option.filter((value) => value.length > 0)),
      Effect.orElseSucceed(() => Option.none<string>()),
    );

  const readCredentials: Effect.Effect<ApnsCredentials | null> = Effect.gen(function* () {
    const [privateKey, keyId, teamId, bundleId] = yield* Effect.all([
      readSecret(APNS_KEY_SECRET),
      readSecret(APNS_KEY_ID_SECRET),
      readSecret(APNS_TEAM_ID_SECRET),
      readSecret(APNS_BUNDLE_ID_SECRET),
    ]);
    return Option.isSome(privateKey) &&
      Option.isSome(keyId) &&
      Option.isSome(teamId) &&
      Option.isSome(bundleId)
      ? {
          privateKey: privateKey.value,
          keyId: keyId.value,
          teamId: teamId.value,
          bundleId: bundleId.value,
        }
      : null;
  });

  const readPrefs = store.listOverrides().pipe(
    Effect.map((overrides): PushPrefs => {
      const byScope = { type: {}, project: {}, thread: {} } as Record<
        "type" | "project" | "thread",
        Record<string, { delta: number; muted: boolean }>
      >;
      for (const override of overrides) {
        byScope[override.scope][override.key] = { delta: override.delta, muted: override.muted };
      }
      return { ...EMPTY_PUSH_PREFS, ...byScope };
    }),
  );

  const readHistory = Effect.fn("ExowattPush.readHistory")(function* (
    threadId: string | null,
    nowMs: number,
  ) {
    const recent = yield* store.listLog({
      sinceIso: DateTime.formatIso(DateTime.makeUnsafe(nowMs - HISTORY_WINDOW_MS)),
      limit: 500,
    });
    // The thread's last decision decides dedupe, however old it is.
    const lastForThread = threadId === null ? [] : yield* store.listLog({ threadId, limit: 1 });
    return [...lastForThread, ...recent.toReversed()].map((entry) => ({
      threadId: entry.threadId,
      dedupeKey: entry.dedupeKey,
      action: entry.action,
      level: entry.level,
      createdAtMs: Date.parse(entry.createdAt),
    }));
  });

  const deliver = Effect.fn("ExowattPush.deliver")(function* (
    decision: PushDecision,
    credentials: ApnsCredentials,
    nowMs: number,
  ) {
    const devices = (yield* store.listDevices()).filter(
      (device) => device.enabled && device.bundleId === credentials.bundleId,
    );
    if (devices.length === 0) return { delivery: null, reason: "no registered devices" };
    const results = yield* Effect.promise(() =>
      deliverApns({
        credentials,
        devices,
        headers: decision.headers ?? {},
        payload: decision.payload,
        nowSeconds: Math.floor(nowMs / 1_000),
        ...(options.origins ? { origins: options.origins } : {}),
      }),
    );
    const dead = results.filter((result) => result.unregister).map((result) => result.deviceId);
    if (dead.length > 0) {
      yield* store.removeDevices(dead);
      yield* Effect.logInfo("unregistered push devices APNs reported dead", { devices: dead });
    }
    const delivered = results.filter((result) => result.status === 200).length;
    const failures = results
      .filter((result) => result.status !== 200)
      .map((result) =>
        `${result.deviceId}: ${result.status ?? "transport"} ${result.reason ?? ""}`.trim(),
      );
    return {
      delivery: [`${delivered}/${results.length} delivered`, ...failures].join("; "),
      reason: null,
    };
  });

  /** Decide, send and log one push. */
  const process = Effect.fn("ExowattPush.process")(function* (
    event: PushEvent,
    threadVisitedAtMs: number | null,
  ) {
    const nowMs = (yield* DateTime.now).epochMilliseconds;
    const credentials = yield* readCredentials;
    const decision = decidePush({
      event,
      prefs: yield* readPrefs,
      history: yield* readHistory(event.threadId, nowMs),
      threadVisitedAtMs,
      nowMs,
    });
    let action = decision.action;
    let reason = decision.reason;
    let delivery: string | null = null;
    if (action === "send") {
      const sent =
        credentials === null
          ? { delivery: null, reason: "APNs key not configured" }
          : yield* deliver(decision, credentials, nowMs);
      if (sent.reason !== null) {
        action = "suppress";
        reason = sent.reason;
      }
      delivery = sent.delivery;
    }
    yield* store.appendLog({
      id: yield* random.uuidV4(),
      createdAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
      type: event.type,
      threadId: event.threadId,
      projectId: event.projectId,
      level: decision.level,
      action,
      reason,
      title: decision.title,
      body: decision.body,
      dedupeKey: event.dedupeKey,
      delivery,
    });
    yield* Effect.logInfo("push decision", {
      type: event.type,
      threadId: event.threadId,
      level: decision.level,
      action,
      reason,
    });
    return { action, level: decision.level, reason };
  });

  const evaluateThreadUnsafe = Effect.fn("ExowattPush.evaluateThread")(function* (
    threadId: ThreadId,
  ) {
    const thread = yield* threads.getThreadShell(threadId);
    if (thread === null) {
      lastKeyByThread.delete(threadId);
      return;
    }
    const project = yield* projects.getById(thread.projectId);
    if (Option.isNone(project)) return;
    const nowMs = (yield* DateTime.now).epochMilliseconds;
    const event = threadPushEvent({
      environmentId: yield* serverEnvironment.getEnvironmentId,
      thread,
      projectTitle: project.value.title,
      nowMs,
    });
    // Every event re-reads the thread; only a new transition reaches the policy.
    const key = event?.dedupeKey ?? "none";
    if (lastKeyByThread.get(threadId) === key) return;
    lastKeyByThread.set(threadId, key);
    if (event === null) return;
    yield* decisionLock.withPermits(1)(process(event, epochMs(thread.lastVisitedAt)));
  });

  const evaluateThreadSafe = (threadId: ThreadId) =>
    evaluateThreadUnsafe(threadId).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("push evaluation failed", { threadId, cause: Cause.pretty(cause) }),
      ),
    );

  const worker = yield* makeAgentAwarenessPublishWorker(evaluateThreadSafe);

  const isConfigured = readCredentials.pipe(Effect.map((credentials) => credentials !== null));

  const registerDevice: ExowattPush["Service"]["registerDevice"] = Effect.fn(
    "ExowattPush.registerDevice",
  )(
    function* (input) {
      yield* store.upsertDevice(
        {
          deviceId: input.deviceId,
          label: input.label,
          apnsToken: input.apnsToken.toLowerCase(),
          bundleId: input.bundleId,
          apnsEnvironment: input.apnsEnvironment,
          enabled: input.enabled ?? true,
        },
        DateTime.formatIso(yield* DateTime.now),
      );
      return { deviceId: input.deviceId, configured: yield* isConfigured };
    },
    Effect.mapError(pushError("register a device")),
  );

  const unregisterDevice: ExowattPush["Service"]["unregisterDevice"] = (input) =>
    store.removeDevices([input.deviceId]).pipe(
      Effect.andThen(isConfigured),
      Effect.map((configured) => ({ deviceId: input.deviceId, configured })),
      Effect.mapError(pushError("unregister a device")),
    );

  const log: ExowattPush["Service"]["log"] = (input) =>
    store.listLog({ threadId: input.threadId, limit: input.limit ?? 100 }).pipe(
      Effect.map((rows) => ({ entries: rows.map(({ dedupeKey: _dedupeKey, ...entry }) => entry) })),
      Effect.mapError(pushError("read the push log")),
    );

  const levels: ExowattPush["Service"]["levels"] = Effect.fn("ExowattPush.levels")(
    function* (input) {
      const targets = [
        ["type", input.type],
        ["project", input.project],
        ["thread", input.thread],
      ] as const;
      const named = targets.filter(([, key]) => key !== undefined);
      if (input.change !== undefined || named.length > 0) {
        if (named.length !== 1 || input.change === undefined) {
          return yield* new ExowattPushError({
            operation: "set a push level",
            reason: "pass exactly one of type, project or thread, with a change",
          });
        }
        const [scope, key] = named[0]!;
        const prefs = yield* readPrefs;
        const next = applyLevelChange(prefs[scope][key!], input.change);
        yield* store.setOverride(
          scope,
          key!,
          next ?? null,
          DateTime.formatIso(yield* DateTime.now),
        );
      }
      const prefs = yield* readPrefs;
      const overrides = yield* store.listOverrides();
      return {
        types: ExowattPushType.literals.map((type) => ({
          type,
          defaultLevel: defaultLevelFor(type),
          level: resolveUserLevel({ type, projectId: null, threadId: null }, prefs),
        })),
        overrides,
        dailyCaps: DAILY_CAPS,
        quietHours: prefs.quietHours ?? DEFAULT_QUIET_HOURS,
        levels: ([1, 2, 3, 4, 5] as const).map((level) => ({
          level,
          name: PUSH_LEVEL_NAMES[level],
        })),
      };
    },
    Effect.mapError((cause) =>
      cause._tag === "ExowattPushError" ? cause : pushError("set a push level")(cause),
    ),
  );

  const notify: ExowattPush["Service"]["notify"] = Effect.fn("ExowattPush.notify")(
    function* (input) {
      const environmentId = yield* serverEnvironment.getEnvironmentId;
      const thread = input.threadId === null ? null : yield* threads.getThreadShell(input.threadId);
      if (input.threadId !== null && thread === null) {
        return yield* new ExowattPushError({
          operation: "notify",
          reason: `thread ${input.threadId} not found`,
        });
      }
      const event: PushEvent = {
        type: "agent_notify",
        environmentId,
        threadId: thread?.id ?? null,
        projectId: thread?.projectId ?? null,
        senderLevel: input.level,
        dedupeKey: null,
        title: input.title,
        body: input.body,
        deepLink: thread === null ? "/" : threadDeepLink(environmentId, thread.id),
      };
      return yield* decisionLock.withPermits(1)(process(event, epochMs(thread?.lastVisitedAt)));
    },
    Effect.mapError((cause) =>
      cause._tag === "ExowattPushError" ? cause : pushError("notify")(cause),
    ),
  );

  const start: ExowattPush["Service"]["start"] = Effect.fn("ExowattPush.start")(function* () {
    if (!(yield* isConfigured)) {
      yield* Effect.logDebug("direct APNs pushes off; no APNs key in the secret store");
      return;
    }
    yield* Effect.logInfo("direct APNs pushes on");
    yield* forkParked(
      Stream.runForEach(threads.streamDomainEvents, (event) =>
        shouldPublishAgentAwarenessEvent(event) || isHandbackEvent(event)
          ? worker.enqueue(event.threadId)
          : Effect.void,
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("push event stream stopped; resubscribing", {
            cause: Cause.pretty(cause),
          }),
        ),
        Effect.andThen(Effect.sleep("5 seconds")),
        Effect.forever,
      ),
    );
  });

  return ExowattPush.of({
    registerDevice,
    unregisterDevice,
    log,
    levels,
    notify,
    evaluateThread: Effect.fn("ExowattPush.evaluateThreadNow")(function* (threadId) {
      yield* worker.enqueue(threadId);
      yield* worker.drain;
    }),
    drain: worker.drain,
    start,
  });
});

export const layer = Layer.effect(
  ExowattPush,
  makeWith({}).pipe(Effect.tap((service) => service.start())),
);
