import { WS_METHODS } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/**
 * Exowatt FluxBots local link: the status stream and the settings commands (the token itself is
 * saved through the FluxBots sidebar's `configure`). Commands run serially per environment so
 * the switch cannot race a grant change.
 */
export function createExowattFluxbotsLinkEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  const concurrency = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  };
  const command = <TTag extends Parameters<typeof createEnvironmentRpcCommand>[1]["tag"]>(
    label: string,
    tag: TTag,
  ) => createEnvironmentRpcCommand(runtime, { label, tag, scheduler, concurrency });

  return {
    status: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:exowatt:fluxbots-link-status",
      tag: WS_METHODS.exowattFluxbotsLinkStatus,
      idleTtlMs: 0,
    }),
    configure: command(
      "environment-data:exowatt:fluxbots-link-configure",
      WS_METHODS.exowattFluxbotsLinkConfigure,
    ),
    bots: command(
      "environment-data:exowatt:fluxbots-link-bots",
      WS_METHODS.exowattFluxbotsLinkBots,
    ),
    setGrant: command(
      "environment-data:exowatt:fluxbots-link-set-grant",
      WS_METHODS.exowattFluxbotsLinkSetGrant,
    ),
    setAccess: command(
      "environment-data:exowatt:fluxbots-link-set-access",
      WS_METHODS.exowattFluxbotsLinkSetAccess,
    ),
  };
}
