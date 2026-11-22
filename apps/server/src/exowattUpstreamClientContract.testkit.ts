// exowatt: decode config-stream events the way a stock T3 Code client (the App Store mobile
// app) does: with upstream's own `ServerConfigStreamEvent`, bundled from upstream's contracts by
// `exowatt/refresh-upstream-client-contract.mjs`. Test-only.
import { ServerConfigStreamEvent } from "@t3tools/contracts";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import * as Upstream from "./test-fixtures/upstream-contracts.gen.js";

const decodeUpstream = Schema.decodeUnknownExit(Upstream.ServerConfigStreamEvent);
const encodeP3 = Schema.encodeUnknownSync(ServerConfigStreamEvent);

/**
 * Encode an event as P3 puts it on the wire, then decode that JSON with upstream's contract.
 * Returns the decode issue, or `null` when a stock client accepts the event.
 */
export function upstreamDecodeIssue(event: ServerConfigStreamEvent): string | null {
  const wire: unknown = JSON.parse(JSON.stringify(encodeP3(event)));
  const exit = decodeUpstream(wire, { errors: "all" });
  return Exit.isSuccess(exit)
    ? null
    : `upstream ${Upstream.UPSTREAM_CONTRACTS_COMMIT} rejects: ${String(exit.cause)}`;
}
