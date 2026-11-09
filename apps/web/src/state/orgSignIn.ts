import { createOrgSignInEnvironmentAtoms } from "@t3tools/client-runtime/state/org-sign-in";

import { connectionAtomRuntime } from "../connection/runtime";

export const orgSignInEnvironment = createOrgSignInEnvironmentAtoms(connectionAtomRuntime);
