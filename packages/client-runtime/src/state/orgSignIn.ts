import { WS_METHODS } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/**
 * "Sign in with <organization>": the status stream plus its four commands, run one at a time
 * per environment so a Sign out cannot race a sign-in still finishing.
 */
export function createOrgSignInEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  const concurrency = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  };
  const command = <
    Tag extends
      | typeof WS_METHODS.orgSignInStart
      | typeof WS_METHODS.orgSignInCancel
      | typeof WS_METHODS.orgSignInRefresh
      | typeof WS_METHODS.orgSignInSignOut,
  >(
    tag: Tag,
  ) =>
    createEnvironmentRpcCommand(runtime, {
      label: `environment-data:${tag}`,
      tag,
      scheduler,
      concurrency,
    });

  return {
    status: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:org-sign-in-status",
      tag: WS_METHODS.orgSignInStatus,
      // The welcome wizard and Settings both read it.
      idleTtlMs: 60_000,
    }),
    start: command(WS_METHODS.orgSignInStart),
    cancel: command(WS_METHODS.orgSignInCancel),
    refresh: command(WS_METHODS.orgSignInRefresh),
    signOut: command(WS_METHODS.orgSignInSignOut),
  };
}
