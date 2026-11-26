// Exowatt distro: the FluxBots "Bots" sidebar and chat view. The personal
// `fxb_` token lives in the server's secret store and never crosses the wire;
// every schema here is a projection P3 owns, so the web client never depends
// on fields the FluxBots service may rename or add.
import * as Schema from "effect/Schema";

/**
 * The platform edge, not the AWS host `fluxbots.dev.exowatt.com`: the office resolver and VPN
 * shadow the dev name with a proxy that serves a self-signed certificate, so laptops on the
 * office network got "Transport error" (fluxbots `docs/runbook.md`). The edge answers both
 * inside and outside the office and carries the link's SSE stream.
 */
export const EXOWATT_FLUXBOTS_DEFAULT_BASE_URL = "https://fluxbots.apps.exowatt.com";
export const EXOWATT_LIGHTSPEED_DEFAULT_URL = "https://lightspeed.exowatt.com";
/** Pinned bots the sidebar shows at most. */
export const EXOWATT_FLUXBOTS_MAX_PINNED = 2;

/** `environment` means `P3_FLUXBOTS_TOKEN` is set on the server and wins over Settings. */
export const ExowattFluxbotsTokenSource = Schema.Literals(["none", "settings", "environment"]);
export type ExowattFluxbotsTokenSource = typeof ExowattFluxbotsTokenSource.Type;

export const ExowattFluxbotsStatus = Schema.Struct({
  configured: Schema.Boolean,
  tokenSource: ExowattFluxbotsTokenSource,
  baseUrl: Schema.String,
  lightspeedUrl: Schema.String,
  /** Last request failure, already human-readable; null when the last request worked. */
  lastError: Schema.NullOr(Schema.String),
});
export type ExowattFluxbotsStatus = typeof ExowattFluxbotsStatus.Type;

export const ExowattFluxbotsConfigureInput = Schema.Struct({
  /** Write-only. A non-empty token replaces the stored one; `null` clears it. */
  token: Schema.NullOr(Schema.String),
});
export type ExowattFluxbotsConfigureInput = typeof ExowattFluxbotsConfigureInput.Type;

export const ExowattFluxbotsTestResult = Schema.Struct({
  ok: Schema.Boolean,
  /** Bots the token can see; null when the test failed. */
  botCount: Schema.NullOr(Schema.Number),
  error: Schema.NullOr(Schema.String),
});
export type ExowattFluxbotsTestResult = typeof ExowattFluxbotsTestResult.Type;

export const ExowattFluxbotsBot = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  handle: Schema.NullOr(Schema.String),
  ownerName: Schema.NullOr(Schema.String),
  /** FluxBots' lifecycle status (`idle`, `working`, `waiting_human`, `paused`, `error`, ...). */
  status: Schema.String,
});
export type ExowattFluxbotsBot = typeof ExowattFluxbotsBot.Type;

export const ExowattFluxbotsAttentionKind = Schema.Literals(["ask", "needs_you", "waiting"]);
export type ExowattFluxbotsAttentionKind = typeof ExowattFluxbotsAttentionKind.Type;

export const ExowattFluxbotsAttentionItem = Schema.Struct({
  botId: Schema.String,
  kind: ExowattFluxbotsAttentionKind,
  threadId: Schema.NullOr(Schema.String),
  summary: Schema.NullOr(Schema.String),
  since: Schema.String,
});
export type ExowattFluxbotsAttentionItem = typeof ExowattFluxbotsAttentionItem.Type;

export const ExowattFluxbotsAttention = Schema.Struct({
  items: Schema.Array(ExowattFluxbotsAttentionItem),
});
export type ExowattFluxbotsAttention = typeof ExowattFluxbotsAttention.Type;

export const ExowattFluxbotsThread = Schema.Struct({
  id: Schema.String,
  title: Schema.NullOr(Schema.String),
  /** ISO time of the newest message, falling back to the thread's last update. */
  lastActivityAt: Schema.String,
  unreadCount: Schema.Number,
});
export type ExowattFluxbotsThread = typeof ExowattFluxbotsThread.Type;

export const ExowattFluxbotsThreadList = Schema.Struct({
  items: Schema.Array(ExowattFluxbotsThread),
});
export type ExowattFluxbotsThreadList = typeof ExowattFluxbotsThreadList.Type;

/** A pending or settled ask block: P3 shows it and links to Lightspeed to answer. */
export const ExowattFluxbotsAsk = Schema.Struct({
  requestId: Schema.String,
  prompt: Schema.String,
  status: Schema.String,
});
export type ExowattFluxbotsAsk = typeof ExowattFluxbotsAsk.Type;

export const ExowattFluxbotsMessage = Schema.Struct({
  id: Schema.String,
  seq: Schema.Number,
  authorKind: Schema.String,
  /** The message's text blocks joined, as markdown; empty when it has none. */
  text: Schema.String,
  asks: Schema.Array(ExowattFluxbotsAsk),
  /** Block types P3 does not render (`steps`, `file`, ...), once each, in order. */
  chips: Schema.Array(Schema.String),
  runId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
export type ExowattFluxbotsMessage = typeof ExowattFluxbotsMessage.Type;

export const ExowattFluxbotsReadThreadInput = Schema.Struct({
  threadId: Schema.String,
  /** Message `seq` to page back from. */
  before: Schema.optionalKey(Schema.Number),
});
export type ExowattFluxbotsReadThreadInput = typeof ExowattFluxbotsReadThreadInput.Type;

export const ExowattFluxbotsThreadMessages = Schema.Struct({
  /** Oldest first, ready to render top to bottom. */
  items: Schema.Array(ExowattFluxbotsMessage),
  /** Pass as `before` for older messages; null at the start of the thread. */
  nextBefore: Schema.NullOr(Schema.Number),
});
export type ExowattFluxbotsThreadMessages = typeof ExowattFluxbotsThreadMessages.Type;

export const ExowattFluxbotsStartChatInput = Schema.Struct({
  botId: Schema.String,
  text: Schema.String,
});
export type ExowattFluxbotsStartChatInput = typeof ExowattFluxbotsStartChatInput.Type;

export const ExowattFluxbotsStartChatResult = Schema.Struct({
  threadId: Schema.String,
  runId: Schema.String,
});
export type ExowattFluxbotsStartChatResult = typeof ExowattFluxbotsStartChatResult.Type;

export const ExowattFluxbotsSendMessageInput = Schema.Struct({
  threadId: Schema.String,
  text: Schema.String,
});
export type ExowattFluxbotsSendMessageInput = typeof ExowattFluxbotsSendMessageInput.Type;

export const ExowattFluxbotsSendMessageResult = Schema.Struct({
  runId: Schema.String,
});
export type ExowattFluxbotsSendMessageResult = typeof ExowattFluxbotsSendMessageResult.Type;

export const ExowattFluxbotsRunStatus = Schema.Struct({
  runId: Schema.String,
  /** FluxBots' run status: `queued`, `running`, `waiting_input`, `waiting_approval`, `done`, `failed`, `cancelled`. P3 adds `unavailable` when the read itself fails. */
  status: Schema.String,
  /** Why P3 could not read the run (`status: "unavailable"`); polling stops on it. */
  reason: Schema.optionalKey(Schema.String),
});
export type ExowattFluxbotsRunStatus = typeof ExowattFluxbotsRunStatus.Type;

export class ExowattFluxbotsError extends Schema.TaggedError<ExowattFluxbotsError>()(
  "ExowattFluxbotsError",
  {
    operation: Schema.String,
    reason: Schema.String,
    httpStatus: Schema.optionalKey(Schema.Number),
    /** `startChat` created this thread before the message failed; retry there. */
    threadId: Schema.optionalKey(Schema.String),
  },
) {
  override get message(): string {
    return `FluxBots ${this.operation} failed: ${this.reason}`;
  }
}

/** A run that will not change again without the person. */
export function exowattFluxbotsRunSettled(status: string): boolean {
  return (
    status === "done" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "unavailable" ||
    status === "waiting_input" ||
    status === "waiting_approval"
  );
}

const trimSlash = (url: string) => url.replace(/\/+$/, "");

/** Lightspeed deep links; P3 never resolves asks or edits bots itself. */
export function exowattLightspeedBotUrl(lightspeedUrl: string, botId: string): string {
  return `${trimSlash(lightspeedUrl)}/agents/${encodeURIComponent(botId)}`;
}

export function exowattLightspeedBotSettingsUrl(lightspeedUrl: string, botId: string): string {
  return `${exowattLightspeedBotUrl(lightspeedUrl, botId)}?tab=config`;
}

export function exowattLightspeedThreadUrl(
  lightspeedUrl: string,
  botId: string,
  threadId: string,
): string {
  return `${exowattLightspeedBotUrl(lightspeedUrl, botId)}?tab=chat&thread=${encodeURIComponent(threadId)}`;
}
