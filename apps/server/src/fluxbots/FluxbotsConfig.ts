/**
 * Pure pieces of the FluxBots integration: how the stored token and the environment combine into
 * the credential in force, how HTTP failures read to a person, and the lenient projections from
 * FluxBots' wire shapes to P3's own. No I/O; `FluxbotsService` is the effectful shell.
 *
 * @module FluxbotsConfig
 */
import {
  EXOWATT_FLUXBOTS_DEFAULT_BASE_URL,
  EXOWATT_LIGHTSPEED_DEFAULT_URL,
  type ExowattFluxbotsAsk,
  type ExowattFluxbotsAttentionItem,
  type ExowattFluxbotsBot,
  ExowattFluxbotsError,
  type ExowattFluxbotsMessage,
  type ExowattFluxbotsThread,
  type ExowattFluxbotsThreadMessages,
  type ExowattFluxbotsTokenSource,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** Secret-store entry holding what Settings saved. Token included, so it never leaves the server. */
export const FLUXBOTS_CONFIG_SECRET = "exowatt-fluxbots-config";

export const FLUXBOTS_TOKEN_ENV = "P3_FLUXBOTS_TOKEN";
const FLUXBOTS_URL_ENV = "P3_FLUXBOTS_URL";
const LIGHTSPEED_URL_ENV = "P3_LIGHTSPEED_URL";

export const FluxbotsStoredConfig = Schema.Struct({
  token: Schema.optionalKey(Schema.String),
  baseUrl: Schema.optionalKey(Schema.String),
});
export type FluxbotsStoredConfig = typeof FluxbotsStoredConfig.Type;

export const decodeFluxbotsStoredConfig = Schema.decodeUnknownOption(
  Schema.fromJsonString(FluxbotsStoredConfig),
);
export const encodeFluxbotsStoredConfig = Schema.encodeSync(
  Schema.fromJsonString(FluxbotsStoredConfig),
);

/**
 * The credential in force. Shared with every other FluxBots client on this server (the local
 * link `p3` in `FluxbotsLink`), so there is one token and one address per person, not one per
 * feature.
 */
export interface FluxbotsCredential {
  readonly token: string | null;
  readonly tokenSource: ExowattFluxbotsTokenSource;
  readonly baseUrl: string;
  readonly lightspeedUrl: string;
}

const nonEmpty = (value: string | undefined | null): string | null => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

/** A link target (Lightspeed): any http(s) origin, since no token is sent there. */
function normalizeFluxbotsUrl(raw: string | undefined | null): string | null {
  const trimmed = raw?.trim() ?? "";
  if (trimmed.length === 0) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const isExowattHost = (hostname: string) =>
  hostname === "exowatt.com" || hostname.endsWith(".exowatt.com");

/**
 * The origin FluxBots is reached at, or `null`. The personal token goes wherever this points
 * (the sidebar's requests and the local link's), so only https on `exowatt.com` or under it,
 * plus loopback for a local FluxBots or a test server; credentials in the URL are refused and
 * paths dropped, since the clients own `/v1/...`.
 */
export function normalizeFluxbotsBaseUrl(raw: string | undefined | null): string | null {
  const trimmed = raw?.trim() ?? "";
  if (trimmed.length === 0) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.username !== "" || url.password !== "") return null;
  if (LOOPBACK_HOSTS.has(url.hostname)) {
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  }
  return url.protocol === "https:" && isExowattHost(url.hostname) ? url.origin : null;
}

/** Whether a full request URL may carry the token: its origin passes the allowlist above. */
export function isAllowedFluxbotsRequestUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return normalizeFluxbotsBaseUrl(url.origin) === url.origin;
  } catch {
    return false;
  }
}

/** The environment token wins, as for feads: a headless server is configured that way. */
export function resolveFluxbotsCredential(
  stored: FluxbotsStoredConfig,
  env: Readonly<Record<string, string | undefined>>,
): FluxbotsCredential {
  const envToken = nonEmpty(env[FLUXBOTS_TOKEN_ENV]);
  const storedToken = nonEmpty(stored.token);
  return {
    token: envToken ?? storedToken,
    tokenSource: envToken ? "environment" : storedToken ? "settings" : "none",
    // An address off the allowlist (a hand-edited secret, a stray env var) falls back to the
    // default rather than sending the token there.
    baseUrl:
      normalizeFluxbotsBaseUrl(stored.baseUrl) ??
      normalizeFluxbotsBaseUrl(env[FLUXBOTS_URL_ENV]) ??
      EXOWATT_FLUXBOTS_DEFAULT_BASE_URL,
    lightspeedUrl: normalizeFluxbotsUrl(env[LIGHTSPEED_URL_ENV]) ?? EXOWATT_LIGHTSPEED_DEFAULT_URL,
  };
}

/** Never let a token leak through an error string; FluxBots personal tokens start with `fxb_`. */
export function redactFluxbotsSecrets(text: string): string {
  return text.replace(/fxb_[A-Za-z0-9_-]+/g, "fxb_…");
}

export const FLUXBOTS_TOKEN_REJECTED =
  "FluxBots rejected the token. Mint a new one in Lightspeed › Agents › Connect.";
export const FLUXBOTS_NOT_CONFIGURED = "Connect FluxBots in Settings › Sharing & access first.";

const ErrorBody = Schema.Struct({
  error: Schema.optionalKey(
    Schema.Union([Schema.String, Schema.Struct({ message: Schema.optionalKey(Schema.String) })]),
  ),
  message: Schema.optionalKey(Schema.String),
});
const decodeErrorBody = Schema.decodeUnknownOption(ErrorBody);

function errorBodyMessage(json: unknown): string | null {
  const body = Option.getOrNull(decodeErrorBody(json));
  if (body === null) return null;
  if (typeof body.error === "string") return nonEmpty(body.error);
  return nonEmpty(body.error?.message) ?? nonEmpty(body.message);
}

/** A non-2xx FluxBots answer, as the typed error the client shows. */
export function fluxbotsHttpFailure(
  operation: string,
  status: number,
  json: unknown,
): ExowattFluxbotsError {
  const reason =
    status === 401 || status === 403
      ? FLUXBOTS_TOKEN_REJECTED
      : status === 404
        ? "Not found, or not visible to this token."
        : `FluxBots answered ${status}${(() => {
            const detail = errorBodyMessage(json);
            return detail ? `: ${detail}` : ".";
          })()}`;
  return new ExowattFluxbotsError({
    operation,
    reason: redactFluxbotsSecrets(reason),
    httpStatus: status,
  });
}

export function fluxbotsNetworkFailure(
  operation: string,
  reason: "network" | "timeout",
  detail: string,
): ExowattFluxbotsError {
  return new ExowattFluxbotsError({
    operation,
    reason: redactFluxbotsSecrets(
      reason === "timeout"
        ? "FluxBots did not answer in time."
        : `Could not reach FluxBots (${detail}).`,
    ),
  });
}

// Wire decoders. FluxBots adds fields often, so each projects only what P3 shows and ignores the
// rest; one malformed row is dropped rather than failing the whole list.

const OptionalString = Schema.optionalKey(Schema.NullOr(Schema.String));

const WireBot = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  handle: OptionalString,
  ownerName: OptionalString,
  status: Schema.optionalKey(Schema.String),
});
const WireAttention = Schema.Struct({
  botId: Schema.String,
  kind: Schema.String,
  threadId: OptionalString,
  summary: OptionalString,
  since: Schema.String,
});
const WireThread = Schema.Struct({
  id: Schema.String,
  title: OptionalString,
  lastMessageAt: OptionalString,
  updatedAt: Schema.String,
  unreadCount: Schema.optionalKey(Schema.Number),
});
const WireBlock = Schema.Struct({
  type: Schema.String,
  text: Schema.optionalKey(Schema.String),
  requestId: Schema.optionalKey(Schema.String),
  prompt: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
});
const WireMessage = Schema.Struct({
  id: Schema.String,
  seq: Schema.Number,
  authorKind: Schema.String,
  blocks: Schema.Array(Schema.Unknown),
  runId: OptionalString,
  createdAt: Schema.String,
});
const WirePage = Schema.Struct({
  items: Schema.Array(Schema.Unknown),
  nextCursor: OptionalString,
});
const WireIdOnly = Schema.Struct({ id: Schema.String });
const WireRunEnvelope = Schema.Struct({
  run: Schema.optionalKey(Schema.Struct({ id: Schema.String, status: Schema.String })),
  id: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
});
const WireSendResult = Schema.Struct({ run: WireIdOnly });

const decodeBot = Schema.decodeUnknownOption(WireBot);
const decodeAttention = Schema.decodeUnknownOption(WireAttention);
const decodeThread = Schema.decodeUnknownOption(WireThread);
const decodeBlock = Schema.decodeUnknownOption(WireBlock);
const decodeMessage = Schema.decodeUnknownOption(WireMessage);
const decodePage = Schema.decodeUnknownOption(WirePage);
const decodeIdOnly = Schema.decodeUnknownOption(WireIdOnly);
const decodeRunEnvelope = Schema.decodeUnknownOption(WireRunEnvelope);
const decodeSendResult = Schema.decodeUnknownOption(WireSendResult);

function pageItems<A>(json: unknown, decode: (row: unknown) => Option.Option<A>): A[] {
  const page = Option.getOrNull(decodePage(json));
  if (page === null) return [];
  return page.items.flatMap((row) => Option.toArray(decode(row)));
}

export function projectBots(json: unknown): ExowattFluxbotsBot[] {
  return pageItems(json, decodeBot).map((bot) => ({
    id: bot.id,
    name: bot.name,
    handle: nonEmpty(bot.handle),
    ownerName: nonEmpty(bot.ownerName),
    status: bot.status ?? "idle",
  }));
}

export function projectAttention(json: unknown): ExowattFluxbotsAttentionItem[] {
  return pageItems(json, decodeAttention).map((item) => ({
    botId: item.botId,
    // A kind newer than this client still counts as waiting on you rather than vanishing.
    kind: item.kind === "ask" || item.kind === "needs_you" ? item.kind : "waiting",
    threadId: nonEmpty(item.threadId),
    summary: nonEmpty(item.summary),
    since: item.since,
  }));
}

export function projectThreads(json: unknown): ExowattFluxbotsThread[] {
  return pageItems(json, decodeThread).map((thread) => ({
    id: thread.id,
    title: nonEmpty(thread.title),
    lastActivityAt: nonEmpty(thread.lastMessageAt) ?? thread.updatedAt,
    unreadCount: thread.unreadCount ?? 0,
  }));
}

/** Progress chatter the bot posts while it works; FluxBots' own clients hide it too. */
const WORKING_TEXT = /^\[working:/;
/** Block types that carry nothing worth a chip. */
const SILENT_BLOCKS = new Set(["text", "ask", "presence", "meta"]);

/** One wire message as P3 renders it, or null when nothing in it is worth showing. */
function projectMessage(row: unknown): ExowattFluxbotsMessage | null {
  const message = Option.getOrNull(decodeMessage(row));
  if (message === null) return null;
  const texts: string[] = [];
  const asks: ExowattFluxbotsAsk[] = [];
  const chips: string[] = [];
  for (const raw of message.blocks) {
    const block = Option.getOrNull(decodeBlock(raw));
    if (block === null) continue;
    if (block.type === "text") {
      const text = block.text?.trim();
      if (text) texts.push(text);
    } else if (block.type === "ask") {
      if (block.requestId && block.prompt) {
        asks.push({
          requestId: block.requestId,
          prompt: block.prompt,
          status: block.status ?? "pending",
        });
      }
    } else if (!SILENT_BLOCKS.has(block.type) && !chips.includes(block.type)) {
      chips.push(block.type);
    }
  }
  // Only bots emit working chatter; a person's own text always shows.
  const visibleTexts =
    message.authorKind === "bot" ? texts.filter((text) => !WORKING_TEXT.test(text)) : texts;
  if (visibleTexts.length === 0 && asks.length === 0 && chips.length === 0) return null;
  return {
    id: message.id,
    seq: message.seq,
    authorKind: message.authorKind,
    text: visibleTexts.join("\n\n"),
    asks,
    chips,
    runId: nonEmpty(message.runId),
    createdAt: message.createdAt,
  };
}

/** FluxBots pages newest first; P3 renders oldest first. */
export function projectThreadMessages(json: unknown): ExowattFluxbotsThreadMessages {
  const page = Option.getOrNull(decodePage(json));
  if (page === null) return { items: [], nextBefore: null };
  const items = page.items.flatMap((row) => {
    const message = projectMessage(row);
    return message === null ? [] : [message];
  });
  items.sort((left, right) => left.seq - right.seq);
  const cursor = Number(page.nextCursor ?? Number.NaN);
  return { items, nextBefore: Number.isFinite(cursor) ? cursor : null };
}

export function decodeCreatedId(json: unknown): string | null {
  return Option.getOrNull(decodeIdOnly(json))?.id ?? null;
}

export function decodeSentRunId(json: unknown): string | null {
  return Option.getOrNull(decodeSendResult(json))?.run.id ?? null;
}

/** `GET /v1/runs/:id` answers `{run, attempts, effects}`; a bare Run is accepted too. */
export function decodeRunStatus(json: unknown): string | null {
  const body = Option.getOrNull(decodeRunEnvelope(json));
  if (body === null) return null;
  return body.run?.status ?? body.status ?? null;
}
