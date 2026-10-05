/**
 * Exowatt: PhiAdapterV2 — Phi on upstream's Pi adapter.
 *
 * Phi is Exowatt's Pi fork and speaks Pi's RPC protocol, so it runs on
 * `makePiAdapterV2` under the `phi` driver. This file holds only what Phi adds
 * on top of Pi:
 *
 * - unsolicited runs (extension follow-ups, background subagent results)
 *   become continuation turns instead of stopping the session;
 * - `set_model` is session-scoped (`persist: false`);
 * - the `workspace-state` record's `awaiting-human` end state becomes the
 *   thread's pending question, superseded by the next turn;
 * - refusal/error fallbacks adopt the model Phi switched to and leave a notice;
 * - the session environment carries P3's feads credential, read per session.
 */
import {
  MessageId,
  PhiSettings,
  ProviderDriverKind,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { HostProcessEnvironment } from "@t3tools/shared/hostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ChildProcessSpawner } from "effect/unstable/process";

import * as ServerConfig from "../../config.ts";
import { FeadsService } from "../../feads/FeadsService.ts";
import {
  phiFeadsEnvironment,
  type P3FeadsCredential,
} from "../../provider/phi/PhiFeadsEnvironment.ts";
import {
  phiWorkspaceStateFromEntryAppended,
  phiWorkspaceStateQuestion,
  type PhiWorkspaceStateRecord,
} from "../../provider/phi/PhiWorkspaceState.ts";
import { mergeProviderInstanceEnvironment } from "../../provider/ProviderInstanceEnvironment.ts";
import * as IdAllocator from "../IdAllocator.ts";
import {
  ProviderAdapterDriverCreateError,
  type ProviderAdapterDriver,
  type ProviderAdapterDriverCreateInput,
} from "../ProviderAdapterDriver.ts";
import * as ProviderContinuationRequests from "../ProviderContinuationRequests.ts";
import {
  makePiAdapterV2,
  type PiAdapterV2Flavor,
  type PiAdapterV2HookTurn,
  type PiAdapterV2SessionHookContext,
  type PiAdapterV2SessionHooks,
} from "./PiAdapterV2.ts";
import { piRecordField, piRecordString, type PiRpcRecord } from "./PiRpc.ts";

export const PHI_PROVIDER = ProviderDriverKind.make("phi");
const DEFAULT_PHI_SETTINGS: PhiSettings = Schema.decodeSync(PhiSettings)({});

const PHI_MCP_BROWSER_AUTH_ENV = "PHI_MCP_BROWSER_AUTH";

/** A question raised by an `awaiting-human` record, open until answered or superseded. */
interface PendingPhiQuestion {
  readonly runtimeRequest: OrchestrationV2RuntimeRequest;
  readonly node: OrchestrationV2ExecutionNode;
  readonly turnItem: OrchestrationV2TurnItem;
}

const PHI_FALLBACK_EVENTS = new Set([
  "refusal_fallback",
  "refusal_fallback_exhausted",
  "refusal_fallback_restored",
  "error_fallback",
  "error_fallback_exhausted",
  "error_fallback_restored",
]);

/**
 * Notice text for a fallback event. `from`/`to` are `provider/id` refs;
 * `*_exhausted` carries `from` + `tried[]` and no `to`. `error_fallback`
 * carries `reason`, `refusal_fallback` carries `explanation` + `category`.
 */
function phiFallbackNotice(type: string, event: PiRpcRecord): string {
  const target = piRecordString(event, "to");
  const from = piRecordString(event, "from");
  const reason =
    piRecordString(event, "reason") ??
    piRecordString(event, "explanation") ??
    piRecordString(event, "category");
  const triedField = piRecordField(event, "tried");
  const tried = Array.isArray(triedField)
    ? triedField.filter((entry): entry is string => typeof entry === "string")
    : [];
  const headline = type.endsWith("_exhausted")
    ? `Phi exhausted its fallback chain after ${from ?? "the selected model"}${
        tried.length > 0 ? ` (tried: ${tried.join(", ")})` : ""
      }`
    : target === undefined
      ? `Phi fallback: ${type}`
      : type.endsWith("_restored")
        ? `Phi restored ${target} after its fallback`
        : `Phi rerouted to ${target}${from ? ` from ${from}` : ""}`;
  return reason ? `${headline}: ${reason}` : headline;
}

export function makePhiSessionHooks(
  idAllocator: IdAllocator.IdAllocatorV2["Service"],
): (context: PiAdapterV2SessionHookContext) => PiAdapterV2SessionHooks {
  return (context) => {
    let pendingQuestion: PendingPhiQuestion | null = null;
    let turnWorkspaceState: { providerTurnId: string; record: PhiWorkspaceStateRecord } | null =
      null;

    const raiseQuestion = Effect.fnUntraced(function* (turn: PiAdapterV2HookTurn, prompt: string) {
      if (pendingQuestion !== null) yield* closeQuestion(pendingQuestion);
      const createdAt = yield* DateTime.now;
      const nativeRequestId = `workspace-state:${turn.providerTurn.id}`;
      const requestId = yield* idAllocator.allocate.runtimeRequest({
        driver: context.driver,
        providerTurnId: turn.providerTurn.id,
        nativeRequestId,
      });
      const nodeId = idAllocator.derive.approvalNode({ requestId });
      const nativeRef = {
        driver: context.driver,
        nativeId: nativeRequestId,
        strength: "weak" as const,
      };
      // Message-mode: the answer is an ordinary next message, so the question
      // outlives the Phi process and never blocks the thread.
      const runtimeRequest: OrchestrationV2RuntimeRequest = {
        id: requestId,
        nodeId,
        providerTurnId: turn.providerTurn.id,
        nativeRequestRef: nativeRef,
        kind: "user_input",
        status: "pending",
        responseCapability: { type: "message" },
        createdAt,
        resolvedAt: null,
      };
      const node: OrchestrationV2ExecutionNode = {
        id: nodeId,
        threadId: turn.turnInput.threadId,
        runId: turn.turnInput.runId,
        parentNodeId: turn.turnInput.rootNodeId,
        rootNodeId: turn.turnInput.rootNodeId,
        kind: "user_input_request",
        status: "waiting",
        countsForRun: false,
        providerThreadId: turn.providerThread.id,
        providerTurnId: turn.providerTurn.id,
        nativeItemRef: nativeRef,
        runtimeRequestId: requestId,
        checkpointScopeId: null,
        startedAt: createdAt,
        completedAt: null,
      };
      const turnItem: OrchestrationV2TurnItem = {
        id: idAllocator.derive.approvalTurnItem({ requestId }),
        threadId: turn.turnInput.threadId,
        runId: turn.turnInput.runId,
        nodeId,
        providerThreadId: turn.providerThread.id,
        providerTurnId: turn.providerTurn.id,
        nativeItemRef: nativeRef,
        parentItemId: null,
        ordinal: turn.itemOrdinal(nativeRequestId),
        status: "waiting",
        title: "Waiting on you",
        startedAt: createdAt,
        completedAt: null,
        updatedAt: createdAt,
        type: "user_input_request",
        requestId,
        responseMode: "message",
        questions: [
          {
            id: "decision",
            header: "Phi",
            question: prompt,
            options: [],
            allowCustomAnswer: true,
          },
        ],
      };
      pendingQuestion = { runtimeRequest, node, turnItem };
      yield* context.emit({
        type: "runtime_request.updated",
        driver: context.driver,
        threadId: turn.turnInput.threadId,
        runtimeRequest,
      });
      yield* context.emit({ type: "node.updated", driver: context.driver, node });
      yield* context.emit({ type: "turn_item.updated", driver: context.driver, turnItem });
    });

    /** A new turn makes the question stale: the record described the previous turn's end. */
    const closeQuestion = Effect.fnUntraced(function* (question: PendingPhiQuestion) {
      pendingQuestion = null;
      const closedAt = yield* DateTime.now;
      // `expired`, not `cancelled`: message-mode cancellations are filtered as
      // stale by the event sink, which would leave the question pending.
      yield* context.emit({
        type: "runtime_request.updated",
        driver: context.driver,
        threadId: question.node.threadId,
        runtimeRequest: { ...question.runtimeRequest, status: "expired", resolvedAt: closedAt },
      });
      yield* context.emit({
        type: "node.updated",
        driver: context.driver,
        node: { ...question.node, status: "completed", completedAt: closedAt },
      });
      yield* context.emit({
        type: "turn_item.updated",
        driver: context.driver,
        turnItem: {
          ...question.turnItem,
          status: "completed",
          completedAt: closedAt,
          updatedAt: closedAt,
        },
      });
    });

    const onFallback = Effect.fnUntraced(function* (type: string, event: PiRpcRecord) {
      const target = piRecordString(event, "to");
      if (target !== undefined) {
        const thinkingLevel = piRecordString(event, "thinkingLevel");
        // A refusal escalation is sticky in Phi: adopt it without forcing the
        // thread's model back. An error reroute is host-managed and clamps the
        // thinking level, so the thread's selection is re-sent next turn.
        yield* context.adoptModel({
          model: target,
          ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
          reassertSelection: type.startsWith("error_fallback"),
        });
      }
      yield* context.emitNotice({ message: phiFallbackNotice(type, event), notifyType: "warning" });
    });

    return {
      onTurnStart: (turn) => {
        turnWorkspaceState = null;
        const question = pendingQuestion;
        if (question === null) return Effect.void;
        // The question panel's answer already resolved the request in the
        // same transaction that dispatched this message.
        if (
          turn.turnInput.message.messageId ===
          MessageId.make(`async-answer:${question.runtimeRequest.id}`)
        ) {
          pendingQuestion = null;
          return Effect.void;
        }
        return closeQuestion(question).pipe(Effect.ignore({ log: true }));
      },
      onTurnSettled: (turn, status, completedAt) => {
        const pending = turnWorkspaceState;
        turnWorkspaceState = null;
        if (status === "interrupted" || pending?.providerTurnId !== turn.providerTurn.id) {
          return Effect.void;
        }
        const { record } = pending;
        const nativeItemId = `workspace-state:${turn.providerTurn.id}`;
        const recordedAt = DateTime.formatIso(completedAt);
        // A v2 turn item is the durable thread activity: the event sink persists
        // it and projects it to every client, including after session restart.
        return context.emit({
          type: "turn_item.updated",
          driver: context.driver,
          turnItem: {
            id: idAllocator.derive.turnItemFromProviderItem({
              driver: context.driver,
              nativeItemId,
            }),
            threadId: turn.turnInput.threadId,
            runId: turn.turnInput.runId,
            nodeId: turn.turnInput.rootNodeId,
            providerThreadId: turn.providerThread.id,
            providerTurnId: turn.providerTurn.id,
            nativeItemRef: { driver: context.driver, nativeId: nativeItemId, strength: "weak" },
            parentItemId: null,
            ordinal: turn.itemOrdinal(nativeItemId),
            status: "completed",
            title: "Session state",
            startedAt: completedAt,
            completedAt,
            updatedAt: completedAt,
            type: "workspace_state",
            payload: {
              endState: record.endState,
              ...(record.question ? { question: record.question } : {}),
              openItems: [...record.openItems],
              ...(record.feadsEpic ? { feadsEpic: record.feadsEpic } : {}),
              recordedAt,
            },
          },
        });
      },
      onUnhandledEvent: (event) => {
        switch (event["type"]) {
          case "entry_appended": {
            const record = phiWorkspaceStateFromEntryAppended(event);
            const turn = context.activeTurn();
            if (record === undefined || turn === null) return Effect.void;
            turnWorkspaceState = { providerTurnId: turn.providerTurn.id, record };
            if (record.endState !== "awaiting-human") {
              // A later record in the same turn supersedes an earlier hand-back's question.
              return pendingQuestion === null
                ? Effect.void
                : closeQuestion(pendingQuestion).pipe(Effect.ignore({ log: true }));
            }
            return raiseQuestion(turn, phiWorkspaceStateQuestion(record)).pipe(
              Effect.ignore({ log: true }),
            );
          }
          default: {
            const type = piRecordString(event, "type") ?? "";
            if (!PHI_FALLBACK_EVENTS.has(type)) return Effect.void;
            return onFallback(type, event).pipe(Effect.ignore({ log: true }));
          }
        }
      },
    };
  };
}

export const makePhiAdapterV2Flavor = (
  idAllocator: IdAllocator.IdAllocatorV2["Service"],
): PiAdapterV2Flavor => ({
  label: "Phi",
  unsolicitedRuns: "continuation",
  sessionScopedModelSwitch: true,
  makeSessionHooks: makePhiSessionHooks(idAllocator),
});

export type PhiAdapterV2DriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | ServerConfig.ServerConfig;

export const PhiAdapterV2Driver: ProviderAdapterDriver<PhiSettings, PhiAdapterV2DriverEnv> = {
  driverKind: PHI_PROVIDER,
  configSchema: PhiSettings,
  defaultConfig: (): PhiSettings => DEFAULT_PHI_SETTINGS,
  create: Effect.fn("PhiAdapterV2Driver.create")(
    function* (input: ProviderAdapterDriverCreateInput<PhiSettings>) {
      const hostEnvironment = yield* HostProcessEnvironment;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fileSystem = yield* FileSystem.FileSystem;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const serverConfig = yield* ServerConfig.ServerConfig;
      const continuationRequests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
      // Optional so registry tests can build every driver without feads; the
      // server provides it, and without it Phi falls back to the shell's token.
      const feads = yield* Effect.serviceOption(FeadsService);
      if (Option.isNone(feads)) {
        yield* Effect.logWarning("Phi adapter built without FeadsService; P3 feads token unused.");
      }
      const environment = mergeProviderInstanceEnvironment(input.environment, hostEnvironment);
      const feadsCredential: Effect.Effect<P3FeadsCredential | undefined> = Option.isNone(feads)
        ? Effect.succeed(undefined)
        : feads.value.resolvedConfig.pipe(
            Effect.map((config) => ({ token: config.token, baseUrl: config.baseUrl })),
          );
      return makePiAdapterV2({
        instanceId: input.instanceId,
        settings: { ...input.config, enabled: input.enabled },
        environment,
        // Read per session, so re-configuring the feads token in Settings
        // takes effect on the next session instead of at server restart.
        sessionEnvironment: feadsCredential.pipe(
          Effect.map((p3Feads) => ({
            ...phiFeadsEnvironment({ environment, p3Feads }),
            [PHI_MCP_BROWSER_AUTH_ENV]: "1",
          })),
        ),
        spawner,
        fileSystem,
        idAllocator,
        serverConfig,
        driver: PHI_PROVIDER,
        flavor: makePhiAdapterV2Flavor(idAllocator),
        continuationRequests,
      });
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterDriverCreateError({
              driver: PHI_PROVIDER,
              instanceId: input.instanceId,
              detail: "Failed to create Phi adapter.",
              cause,
            }),
        ),
      ),
  ),
};
