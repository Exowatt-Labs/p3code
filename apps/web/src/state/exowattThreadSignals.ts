import { createExowattThreadSignalsEnvironmentAtoms } from "@t3tools/client-runtime/state/exowatt-thread-signals";

import { connectionAtomRuntime } from "../connection/runtime";

export const exowattThreadSignalsEnvironment =
  createExowattThreadSignalsEnvironmentAtoms(connectionAtomRuntime);
