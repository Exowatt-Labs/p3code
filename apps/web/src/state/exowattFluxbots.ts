import { createExowattFluxbotsEnvironmentAtoms } from "@t3tools/client-runtime/state/exowatt-fluxbots";

import { connectionAtomRuntime } from "../connection/runtime";

export const exowattFluxbotsEnvironment =
  createExowattFluxbotsEnvironmentAtoms(connectionAtomRuntime);
