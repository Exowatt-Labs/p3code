/**
 * Exowatt: the thread-signal WebSocket RPC handlers, kept next to the store so
 * `ws.ts` only wraps them and tests can serve them through `RpcTest`.
 */
import { WS_METHODS } from "@t3tools/contracts";

import type { ExowattThreadSignalStore } from "./ExowattThreadSignalStore.ts";

export const makeThreadSignalsRpcHandlers = (store: ExowattThreadSignalStore["Service"]) => ({
  [WS_METHODS.exowattThreadSignalsSubscribe]: () => store.subscribe(),
  [WS_METHODS.exowattThreadSignalsAck]: store.ack,
});
