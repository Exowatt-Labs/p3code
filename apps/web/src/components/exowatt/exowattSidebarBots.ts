import {
  EXOWATT_FLUXBOTS_MAX_PINNED,
  type ExowattFluxbotsAttentionItem,
  type ExowattFluxbotsBot,
} from "@t3tools/contracts";

/** Stored pins, de-duplicated and capped (an older or hand-edited list may hold more). */
export function exowattNormalizePinnedBots(pins: ReadonlyArray<string>): string[] {
  return [...new Set(pins)].slice(0, EXOWATT_FLUXBOTS_MAX_PINNED);
}

export function exowattCanPinBot(pins: ReadonlyArray<string>, botId: string): boolean {
  const current = exowattNormalizePinnedBots(pins);
  return current.includes(botId) || current.length < EXOWATT_FLUXBOTS_MAX_PINNED;
}

/**
 * Unpins a pinned bot; pins another only while there is room, else leaves the list alone. With the
 * visible bots known, a pin the token can no longer see gives up its slot first.
 */
export function exowattTogglePinnedBot(
  pins: ReadonlyArray<string>,
  botId: string,
  visibleBotIds?: ReadonlySet<string>,
): string[] {
  const current = exowattNormalizePinnedBots(
    visibleBotIds === undefined ? pins : pins.filter((id) => visibleBotIds.has(id)),
  );
  if (current.includes(botId)) return current.filter((id) => id !== botId);
  return current.length < EXOWATT_FLUXBOTS_MAX_PINNED ? [...current, botId] : current;
}

export interface ExowattPinnedBotRow {
  readonly bot: ExowattFluxbotsBot;
  readonly attentionCount: number;
}

/** Pinned bots in pin order with what each is waiting on; a pin the token can no longer see drops out. */
export function exowattPinnedBotRows(
  pins: ReadonlyArray<string>,
  bots: ReadonlyArray<ExowattFluxbotsBot>,
  attention: ReadonlyArray<ExowattFluxbotsAttentionItem>,
): ExowattPinnedBotRow[] {
  const byId = new Map(bots.map((bot) => [bot.id, bot]));
  return exowattNormalizePinnedBots(pins).flatMap((id) => {
    const bot = byId.get(id);
    if (bot === undefined) return [];
    return [{ bot, attentionCount: attention.filter((item) => item.botId === id).length }];
  });
}

export type ExowattBotStatusTone = "busy" | "needs-you" | "error" | "paused" | "idle";

export function exowattBotStatusTone(status: string): ExowattBotStatusTone {
  switch (status) {
    case "thinking":
    case "working":
    case "listening":
    case "spawning":
      return "busy";
    case "waiting_human":
      return "needs-you";
    case "error":
      return "error";
    case "paused":
    case "sleeping":
      return "paused";
    default:
      return "idle";
  }
}

/** The thread a failed `startChat` left behind (it was created, the message was not), if any. */
export function exowattFailedChatThreadId(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("threadId" in error)) return null;
  const threadId = (error as { readonly threadId?: unknown }).threadId;
  return typeof threadId === "string" && threadId.length > 0 ? threadId : null;
}
