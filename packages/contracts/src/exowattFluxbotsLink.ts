// Exowatt distro: P3 as a FluxBots local-link client (link `p3`). Additive to the Bots sidebar
// (`exowattFluxbots.ts`): the link reuses that integration's personal token and FluxBots address
// (Settings › Sharing & access › FluxBots), so this file adds only the switch, the link status
// and the bot grants. The token never crosses the wire.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ExowattFluxbotsTokenSource } from "./exowattFluxbots.ts";

/** The link name; bots see its tools as `p3__<tool>`. */
export const EXOWATT_FLUXBOTS_LINK_NAME = "p3";

/**
 * What a granted bot may do through the link; P3 enforces it, on top of the FluxBots grant.
 * `start`: list projects, start threads, read the ones it started. `reply`: also read and message
 * threads it is in contact with. `full`: also list, search, read and message any thread.
 */
export const ExowattFluxbotsLinkAccess = Schema.Literals(["start", "reply", "full"]);
export type ExowattFluxbotsLinkAccess = typeof ExowattFluxbotsLinkAccess.Type;

export const ExowattFluxbotsLinkBotAccess = Schema.Record(Schema.String, ExowattFluxbotsLinkAccess);
export type ExowattFluxbotsLinkBotAccess = typeof ExowattFluxbotsLinkBotAccess.Type;

export const ExowattFluxbotsLinkSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Per bot id; a bot absent here has `start`. */
  botAccess: ExowattFluxbotsLinkBotAccess.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
});
export type ExowattFluxbotsLinkSettings = typeof ExowattFluxbotsLinkSettings.Type;

export const ExowattFluxbotsLinkState = Schema.Literals([
  "disabled",
  "no_token",
  "connecting",
  "connected",
  "offline",
  "token_rejected",
  "superseded",
  "revoked",
]);
export type ExowattFluxbotsLinkState = typeof ExowattFluxbotsLinkState.Type;

export const ExowattFluxbotsGrant = Schema.Struct({
  botId: Schema.String,
  enabled: Schema.Boolean,
  handle: Schema.NullOr(Schema.String),
  name: Schema.NullOr(Schema.String),
});
export type ExowattFluxbotsGrant = typeof ExowattFluxbotsGrant.Type;

export const ExowattFluxbotsLinkStatus = Schema.Struct({
  enabled: Schema.Boolean,
  /** The FluxBots address in force, shared with the Bots sidebar. */
  baseUrl: Schema.String,
  tokenConfigured: Schema.Boolean,
  tokenSource: ExowattFluxbotsTokenSource,
  state: ExowattFluxbotsLinkState,
  linkName: Schema.String,
  linkId: Schema.NullOr(Schema.String),
  ownerUserId: Schema.NullOr(Schema.String),
  /** A short, token-free reason for `offline`, `token_rejected` and the like. */
  lastError: Schema.NullOr(Schema.String),
  grants: Schema.Array(ExowattFluxbotsGrant),
  /** Per bot id; a bot absent here has `start`. */
  botAccess: ExowattFluxbotsLinkBotAccess.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
});
export type ExowattFluxbotsLinkStatus = typeof ExowattFluxbotsLinkStatus.Type;

export const ExowattFluxbotsLinkConfigureInput = Schema.Struct({
  enabled: Schema.Boolean,
});
export type ExowattFluxbotsLinkConfigureInput = typeof ExowattFluxbotsLinkConfigureInput.Type;

export const ExowattFluxbotsLinkBot = Schema.Struct({
  id: Schema.String,
  handle: Schema.String,
  name: Schema.String,
  granted: Schema.Boolean,
  access: ExowattFluxbotsLinkAccess.pipe(Schema.withDecodingDefault(Effect.succeed("start"))),
});
export type ExowattFluxbotsLinkBot = typeof ExowattFluxbotsLinkBot.Type;

/** Only the link owner's own bots; a bot owned by someone else can never be granted. */
export const ExowattFluxbotsLinkBotsResult = Schema.Struct({
  bots: Schema.Array(ExowattFluxbotsLinkBot),
});
export type ExowattFluxbotsLinkBotsResult = typeof ExowattFluxbotsLinkBotsResult.Type;

export const ExowattFluxbotsSetGrantInput = Schema.Struct({
  botId: Schema.String,
  granted: Schema.Boolean,
});
export type ExowattFluxbotsSetGrantInput = typeof ExowattFluxbotsSetGrantInput.Type;

/** Kept when the grant is cleared, so re-granting a bot restores its level. */
export const ExowattFluxbotsSetAccessInput = Schema.Struct({
  botId: Schema.String,
  access: ExowattFluxbotsLinkAccess,
});
export type ExowattFluxbotsSetAccessInput = typeof ExowattFluxbotsSetAccessInput.Type;
