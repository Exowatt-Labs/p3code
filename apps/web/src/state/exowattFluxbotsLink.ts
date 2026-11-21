import { createExowattFluxbotsLinkEnvironmentAtoms } from "@t3tools/client-runtime/state/exowatt-fluxbots-link";

import { connectionAtomRuntime } from "../connection/runtime";

export const exowattFluxbotsLinkEnvironment =
  createExowattFluxbotsLinkEnvironmentAtoms(connectionAtomRuntime);
