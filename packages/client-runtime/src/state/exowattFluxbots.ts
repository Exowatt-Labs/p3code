import { exowattFluxbotsRunSettled, WS_METHODS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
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

  // Bumped by every saved or cleared token: what the old credential read is no longer this person's.
  const credentialEpoch = Atom.family((_environmentId: string) =>
    Atom.make(0).pipe(
      Atom.keepAlive,
      Atom.withLabel("environment-data:exowatt:fluxbots-credential"),
    ),
  );
  const refreshTrigger = ({ environmentId }: { readonly environmentId: string }) =>
    credentialEpoch(environmentId);

  return {
    credentialEpoch,
    status: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:exowatt:fluxbots-status",
      tag: WS_METHODS.exowattFluxbotsGetStatus,
    }),
    bots: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:exowatt:fluxbots-bots",
      tag: WS_METHODS.exowattFluxbotsListBots,
      refreshIntervalMs: ATTENTION_REFRESH_MS,
      refreshTrigger,
      // Stop polling as soon as the last reader unmounts (section turned off).
      idleTtlMs: 0,
    }),
    attention: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:exowatt:fluxbots-attention",
      tag: WS_METHODS.exowattFluxbotsAttention,
      refreshIntervalMs: ATTENTION_REFRESH_MS,
      refreshTrigger,
      // Stop polling as soon as the last reader unmounts (section turned off).
      idleTtlMs: 0,
    }),
    threads: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:exowatt:fluxbots-threads",
      tag: WS_METHODS.exowattFluxbotsListThreads,
      refreshTrigger,
    }),
    messages: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:exowatt:fluxbots-messages",
      tag: WS_METHODS.exowattFluxbotsReadThread,
      refreshTrigger,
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
      onSuccess: ({ environmentId }, registry) =>
        Effect.sync(() => registry.update(credentialEpoch(environmentId), (epoch) => epoch + 1)),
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
