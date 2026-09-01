// Exowatt distro: shared vocabulary for the P3 remote-host flow
// (packages/ssh/src/exowattRemoteServer.ts, apps/desktop, apps/web).
import * as Schema from "effect/Schema";

/**
 * Stable token embedded in the connection error raised when a remote host is
 * still running upstream's stock T3 Code server on the shared ~/.t3 directory.
 * Only the message string survives the trip to the renderer, so the web app
 * keys its one-click remediation off this token rather than on prose.
 */
export const EXOWATT_STOCK_REMOTE_SERVER_CODE = "P3-STOCK-REMOTE-SERVER";

export function isExowattStockRemoteServerError(message: string | null | undefined): boolean {
  return typeof message === "string" && message.includes(EXOWATT_STOCK_REMOTE_SERVER_CODE);
}

/** Result of stopping upstream's stock server on a remote host. */
export const ExowattRemoteStockServerStopResultSchema = Schema.Struct({
  /** What happened to the background-service unit (systemd or launchd). */
  service: Schema.Literals(["disabled", "absent", "unsupported"]),
  /** Stray stock `t3 ... serve` processes that were signalled, if any. */
  stoppedPids: Schema.Array(Schema.Number),
});
export type ExowattRemoteStockServerStopResult =
  typeof ExowattRemoteStockServerStopResultSchema.Type;
