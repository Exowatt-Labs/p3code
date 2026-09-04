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

export const ExowattConnectorId = Schema.Literals(["p3", "feads", "team-activity"]);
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
