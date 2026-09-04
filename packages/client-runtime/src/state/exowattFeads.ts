import { WS_METHODS } from "@t3tools/contracts";
import { Atom } from "effect/unstable/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/**
 * Exowatt feads integration: the status stream plus the three settings
 * commands. Commands run serially per environment so a Save followed by a Test
 * cannot race the token write.
 */
export function createExowattFeadsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  const concurrency = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  };

  return {
    status: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:exowatt:feads-status",
      tag: WS_METHODS.exowattFeadsStatus,
      // Settings and /agents both read it; keep the stream warm between pages.
      idleTtlMs: 60_000,
    }),
    configure: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exowatt:feads-configure",
      tag: WS_METHODS.exowattFeadsConfigure,
      scheduler,
      concurrency,
    }),
    clear: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exowatt:feads-clear",
      tag: WS_METHODS.exowattFeadsClear,
      scheduler,
      concurrency,
    }),
    test: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:exowatt:feads-test",
      tag: WS_METHODS.exowattFeadsTest,
      scheduler,
      concurrency,
    }),
  };
}
