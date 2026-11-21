import { exowattFluxbotsRunSettled, WS_METHODS } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "./runtime.ts";

const ATTENTION_REFRESH_MS = 60_000;
const RUN_POLL_MS = 2_000;

/**
 * Exowatt FluxBots sidebar + chat. Plain request/response queries: each one only refreshes while
 * a view reads it, so a client with the Bots section off makes no FluxBots requests at all.
 */
export function createExowattFluxbotsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  const concurrency = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  };

  return {
    status: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:exowatt:fluxbots-status",
      tag: WS_METHODS.exowattFluxbotsGetStatus,
    }),
    bots: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:exowatt:fluxbots-bots",
      tag: WS_METHODS.exowattFluxbotsListBots,
    }),
    attention: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:exowatt:fluxbots-attention",
      tag: WS_METHODS.exowattFluxbotsAttention,
      refreshIntervalMs: ATTENTION_REFRESH_MS,
    }),
    threads: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:exowatt:fluxbots-threads",
      tag: WS_METHODS.exowattFluxbotsListThreads,
    }),
    messages: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:exowatt:fluxbots-messages",
      tag: WS_METHODS.exowattFluxbotsReadThread,
      idleTtlMs: 60_000,
    }),
    // Polls while the chat view reads it and the run can still move on its own.
    runStatus: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:exowatt:fluxbots-run-status",
      tag: WS_METHODS.exowattFluxbotsRunStatus,
      refreshIntervalMs: RUN_POLL_MS,
      isFinal: (run) => exowattFluxbotsRunSettled(run.status),
      idleTtlMs: 0,
    }),
    configure: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exowatt:fluxbots-configure",
      tag: WS_METHODS.exowattFluxbotsConfigure,
      scheduler,
      concurrency,
    }),
    test: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exowatt:fluxbots-test",
      tag: WS_METHODS.exowattFluxbotsTest,
      scheduler,
      concurrency,
    }),
    startChat: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exowatt:fluxbots-start-chat",
      tag: WS_METHODS.exowattFluxbotsStartChat,
      scheduler,
      concurrency,
    }),
    sendMessage: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exowatt:fluxbots-send-message",
      tag: WS_METHODS.exowattFluxbotsSendMessage,
      scheduler,
      concurrency,
    }),
  };
}
