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
 * - the `workspace-state` record becomes a passive, durable turn item;
 *   `awaiting-human` never creates a runtime question;
 * - refusal/error fallbacks adopt the model Phi switched to and leave a notice;
 * - child processes inherit the desktop-captured login-shell environment for MCP
 *   config; P3's Feads credential is then overlaid per session.
 */
import { PhiSettings, ProviderDriverKind } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ChildProcessSpawner } from "effect/unstable/process";

import * as ServerConfig from "../../config.ts";
import * as HarnessLaunchEnvironment from "../../provider/HarnessLaunchEnvironment.ts";
import { FeadsService } from "../../feads/FeadsService.ts";
import { phiCompactionEnvironment } from "../../provider/phi/PhiCompactionEnvironment.ts";
import {
  FEADS_AGENT_TOKEN_ENV,
  LEGACY_FEADS_TOKEN_ENV,
  phiFeadsDisabled,
  phiFeadsEnvironment,
  type P3FeadsCredential,
} from "../../provider/phi/PhiFeadsEnvironment.ts";
import {
  phiWorkspaceStateFromEntryAppended,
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
  type PiAdapterV2SessionHookContext,
  type PiAdapterV2SessionHooks,
} from "./PiAdapterV2.ts";
import { piRecordField, piRecordString, type PiRpcRecord } from "./PiRpc.ts";

export const PHI_PROVIDER = ProviderDriverKind.make("phi");
const DEFAULT_PHI_SETTINGS: PhiSettings = Schema.decodeSync(PhiSettings)({});

const PHI_MCP_BROWSER_AUTH_ENV = "PHI_MCP_BROWSER_AUTH";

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
    let turnWorkspaceState: { providerTurnId: string; record: PhiWorkspaceStateRecord } | null =
      null;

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
      onTurnStart: () => {
        turnWorkspaceState = null;
        return Effect.void;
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
            // Only the final record of this turn is emitted at settlement.
            turnWorkspaceState = { providerTurnId: turn.providerTurn.id, record };
            return Effect.void;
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
  | HarnessLaunchEnvironment.HarnessLaunchEnvironment
  | IdAllocator.IdAllocatorV2
  | ServerConfig.ServerConfig;

export const PhiAdapterV2Driver: ProviderAdapterDriver<PhiSettings, PhiAdapterV2DriverEnv> = {
  driverKind: PHI_PROVIDER,
  configSchema: PhiSettings,
  defaultConfig: (): PhiSettings => DEFAULT_PHI_SETTINGS,
  create: Effect.fn("PhiAdapterV2Driver.create")(
    function* (input: ProviderAdapterDriverCreateInput<PhiSettings>) {
      const harnessEnvironment = yield* HarnessLaunchEnvironment.forChild();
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
      const environment = mergeProviderInstanceEnvironment(input.environment, harnessEnvironment);
      // The overlay below cannot delete inherited keys. When Phi is opted out,
      // strip both token names from its child environment before opening any session.
      if (phiFeadsDisabled(environment)) {
        delete environment[FEADS_AGENT_TOKEN_ENV];
        delete environment[LEGACY_FEADS_TOKEN_ENV];
      }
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
            ...phiCompactionEnvironment({ environment }),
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
