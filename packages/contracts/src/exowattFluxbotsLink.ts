// Exowatt distro: P3 as a FluxBots local-link client (link `p3`). Additive to the Bots sidebar
// (`exowattFluxbots.ts`): the link reuses that integration's personal token and FluxBots address
// (Settings › Sharing & access › FluxBots), so this file adds only the switch, the link status
// and the bot grants. The token never crosses the wire.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ExowattFluxbotsTokenSource } from "./exowattFluxbots.ts";

/** The link name; bots see its tools as `p3__<tool>`. */
export const EXOWATT_FLUXBOTS_LINK_NAME = "p3";

export const ExowattFluxbotsLinkSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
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
