// Exowatt distro: IPC surface for the P3 remote-host flow. The renderer shows a
// one-click "stop the stock T3 service" action when a connection fails with
// EXOWATT_STOCK_REMOTE_SERVER_CODE (packages/ssh/src/exowattRemoteServer.ts).
import {
  DesktopSshEnvironmentTargetSchema,
  ExowattRemoteStockServerStopResultSchema,
} from "@t3tools/contracts";
import { stopExowattRemoteStockServer } from "@t3tools/ssh/exowattRemoteServer";
import * as Effect from "effect/Effect";

import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as DesktopSshEnvironment from "../../ssh/DesktopSshEnvironment.ts";

export const exowattStopRemoteStockServer = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.EXOWATT_STOP_REMOTE_STOCK_SERVER_CHANNEL,
  payload: DesktopSshEnvironmentTargetSchema,
  result: ExowattRemoteStockServerStopResultSchema,
  handler: Effect.fn("desktop.ipc.exowattRemoteServer.stopStockServer")(function* (target) {
    const sshEnvironment = yield* DesktopSshEnvironment.DesktopSshEnvironment;
    return yield* sshEnvironment.runRemoteOperation(target, stopExowattRemoteStockServer);
  }),
});
