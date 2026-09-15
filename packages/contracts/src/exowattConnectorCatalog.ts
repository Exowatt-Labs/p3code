/**
 * Exowatt distro: the static catalog of MCP connectors P3 offers in
 * Customize › MCP, above each harness's own inventory.
 *
 * It is deliberately plain data rather than an RPC payload: the list is the
 * same for every P3 install, so the client can render it without a round trip
 * and a later PR adds an entry by appending to `EXOWATT_CONNECTOR_CATALOG`.
 * Only the two things the client cannot know come from the server — this
 * server's own origin (see `resolvePrimaryEnvironmentHttpUrl`) and the bearer
 * token minted by `exowatt.connectors.issueAgentToken`.
 */
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ExowattHarnessId } from "./exowattHarnessConfig.ts";

export const ExowattConnectorId = Schema.Literals(["p3", "feads", "team-activity", "fluxbots"]);
export type ExowattConnectorId = typeof ExowattConnectorId.Type;

/**
 * How a connector proves who it is.
 *
 * - `none`: no credential in v1.
 * - `p3-agent-token`: P3 mints it, the same bearer session `t3 agent token`
 *   issues (standard client scopes, labelled so Authorized Clients can show it).
 * - `user-token`: the person pastes it; P3 never stores it, it goes straight
 *   into the harness entry.
 */
export type ExowattConnectorAuth =
  | { readonly kind: "none" }
  | { readonly kind: "p3-agent-token"; readonly tokenLabel: string }
  | {
      readonly kind: "user-token";
      readonly fieldLabel: string;
      readonly placeholder: string;
      readonly help: string;
    };

export interface ExowattConnectorCatalogEntry {
  readonly id: ExowattConnectorId;
  /** Name written into the harness config, and how the harness will show it. */
  readonly serverName: string;
  /** Human title in the catalog row. */
  readonly title: string;
  /** One line, no marketing. */
  readonly description: string;
  /**
   * Absolute URL, or `null` when it is this P3 server's own `/mcp` and has to
   * be resolved from the running server's origin.
   */
  readonly url: string | null;
  readonly auth: ExowattConnectorAuth;
}

export const EXOWATT_CONNECTOR_CATALOG: ReadonlyArray<ExowattConnectorCatalogEntry> = [
  {
    id: "p3",
    serverName: "p3",
    title: "P3 Code",
    description: "Let a coding agent drive P3: threads, transcripts, summaries.",
    url: null,
    auth: { kind: "p3-agent-token", tokenLabel: "coding-agent" },
  },
  {
    id: "feads",
    serverName: "feads",
    title: "feads",
    description: "Exowatt's shared work board for agents and humans.",
    url: "https://feads.apps.exowatt.com/mcp",
    auth: {
      kind: "user-token",
      fieldLabel: "feads agent token",
      placeholder: "fdsa_…",
      help: "From the feads dashboard under Agents; P3 writes it into the harness config and does not keep a copy.",
    },
  },
  {
    id: "team-activity",
    serverName: "team-activity",
    title: "Team activity",
    description: "Daily team activity from feads and GitHub.",
    url: "https://team-activity.mcp.exowatt.com/mcp",
    auth: { kind: "none" },
  },
  {
    id: "fluxbots",
    serverName: "fluxbots",
    title: "FluxBots",
    description:
      "Talk to your FluxBots, read their threads, and create tickets and routines from a coding session.",
    url: "https://fluxbots.dev.exowatt.com/mcp",
    auth: {
      kind: "user-token",
      fieldLabel: "FluxBots personal token",
      placeholder: "fxb_…",
      help: "Mint it in Lightspeed → Agents → Connect; P3 writes it into the selected harness's MCP config as an Authorization header and keeps no copy; revoke it in Lightspeed.",
    },
  },
];

/** Path this server serves its own MCP endpoint on. */
export const EXOWATT_P3_MCP_PATH = "/mcp";

export const ExowattConnectorIssueAgentTokenInput = Schema.Struct({
  /** Shown in Settings › Authorized Clients, e.g. `claude-code`. */
  label: TrimmedNonEmptyString,
});
export type ExowattConnectorIssueAgentTokenInput = typeof ExowattConnectorIssueAgentTokenInput.Type;

export const ExowattConnectorIssueAgentTokenResult = Schema.Struct({
  sessionId: Schema.String,
  token: Schema.String,
  label: Schema.String,
  /** ISO instant the session expires. */
  expiresAt: Schema.String,
  /**
   * Origin recorded in `server-runtime.json`, or `null` when no running server
   * wrote one; the client then falls back to the origin it is connected to.
   */
  origin: Schema.NullOr(Schema.String),
});
export type ExowattConnectorIssueAgentTokenResult =
  typeof ExowattConnectorIssueAgentTokenResult.Type;

export class ExowattConnectorError extends Schema.TaggedErrorClass<ExowattConnectorError>()(
  "ExowattConnectorError",
  {
    operation: Schema.String,
    reason: Schema.String,
  },
) {}

/**
 * What the auto-connect reconciler did to one harness.
 *
 * - `added`: the harness had no `p3` entry and now has one.
 * - `moved`: it had one, pointed at an origin this server no longer listens on.
 * - `rotated`: its token was missing, revoked, unreadable, or about to expire.
 * - `unchanged`: the entry was already good, so nothing was written.
 * - `skipped`: the harness is not installed, or auto-connect is off.
 * - `failed`: P3 could not read or write that harness's config.
 */
export const ExowattConnectorAutoConnectAction = Schema.Literals([
  "added",
  "moved",
  "rotated",
  "unchanged",
  "skipped",
  "failed",
]);
export type ExowattConnectorAutoConnectAction = typeof ExowattConnectorAutoConnectAction.Type;

export const ExowattConnectorAutoConnectHarnessResult = Schema.Struct({
  harness: ExowattHarnessId,
  action: ExowattConnectorAutoConnectAction,
  /** One sentence for a log line or the Customize row; never a token. */
  detail: Schema.String,
});
export type ExowattConnectorAutoConnectHarnessResult =
  typeof ExowattConnectorAutoConnectHarnessResult.Type;

export const ExowattConnectorAutoConnectReport = Schema.Struct({
  /** The `exowattAutoConnectHarnesses` setting as the run saw it. */
  enabled: Schema.Boolean,
  /**
   * Origin the run wrote, from `server-runtime.json`. `null` when no running
   * server had recorded one yet, which is a skip for every harness.
   */
  origin: Schema.NullOr(Schema.String),
  harnesses: Schema.Array(ExowattConnectorAutoConnectHarnessResult),
});
export type ExowattConnectorAutoConnectReport = typeof ExowattConnectorAutoConnectReport.Type;

/** Label and subject of the session P3 mints for one harness. */
export function exowattAutoConnectTokenLabel(harness: string): string {
  return `p3-auto:${harness}`;
}

/** How close to expiry a token gets rotated rather than left in place. */
export const EXOWATT_AUTO_CONNECT_ROTATE_WITHIN_DAYS = 7;
