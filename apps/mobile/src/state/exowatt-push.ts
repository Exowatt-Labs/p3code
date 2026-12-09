// Exowatt distro: push levels and push log on each P3 server (exowatt.push.* RPCs).
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";

export const exowattPushEnvironment = {
  levels: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "environment-data:exowatt-push:levels",
    tag: WS_METHODS.exowattPushLevels,
  }),
  log: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "environment-data:exowatt-push:log",
    tag: WS_METHODS.exowattPushLog,
    refreshIntervalMs: 30_000,
  }),
  changeLevel: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-command:exowatt-push:change-level",
    tag: WS_METHODS.exowattPushLevels,
  }),
};
