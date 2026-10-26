import { WS_METHODS } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/**
 * Exowatt: every open green/yellow/red thread signal in one environment, for
 * the experimental Orchestrator tab. The server pushes the whole open set on
 * subscribe and after every change, so acks need no optimistic state.
 */
export function createExowattThreadSignalsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  return {
    signals: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:exowatt:thread-signals",
      tag: WS_METHODS.exowattThreadSignalsSubscribe,
      idleTtlMs: 60_000,
    }),
    ack: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exowatt:thread-signals-ack",
      tag: WS_METHODS.exowattThreadSignalsAck,
      scheduler,
    }),
  };
}
