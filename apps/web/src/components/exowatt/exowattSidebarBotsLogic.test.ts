import type { ExowattFluxbotsAttentionItem, ExowattFluxbotsBot } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  exowattCanPinBot,
  exowattFailedChatThreadId,
  exowattNormalizePinnedBots,
  exowattPinnedBotRows,
  exowattTogglePinnedBot,
} from "./exowattSidebarBotsLogic";

const bot = (id: string): ExowattFluxbotsBot => ({
  id,
  name: id.toUpperCase(),
  handle: null,
  ownerName: null,
  status: "idle",
});
const waiting = (botId: string): ExowattFluxbotsAttentionItem => ({
  botId,
  kind: "ask",
  threadId: null,
  summary: null,
  since: "2026-11-21T00:00:00Z",
});

describe("exowatt sidebar bot pins", () => {
  it("pins up to two bots and unpins either", () => {
    expect(exowattTogglePinnedBot([], "a")).toEqual(["a"]);
    expect(exowattTogglePinnedBot(["a"], "b")).toEqual(["a", "b"]);
    expect(exowattTogglePinnedBot(["a", "b"], "c")).toEqual(["a", "b"]);
    expect(exowattCanPinBot(["a", "b"], "c")).toBe(false);
    expect(exowattCanPinBot(["a", "b"], "a")).toBe(true);
    expect(exowattTogglePinnedBot(["a", "b"], "a")).toEqual(["b"]);
    expect(exowattNormalizePinnedBots(["a", "a", "b", "c"])).toEqual(["a", "b"]);
    expect(exowattTogglePinnedBot(["gone", "a"], "c", new Set(["a", "c"]))).toEqual(["a", "c"]);
  });

  it("lists pinned bots in pin order with their attention counts, skipping unseen ones", () => {
    expect(
      exowattPinnedBotRows(
        ["b", "gone", "a"],
        [bot("a"), bot("b")],
        [waiting("a"), waiting("b"), waiting("a")],
      ),
    ).toEqual([{ bot: bot("b"), attentionCount: 1 }]);
    expect(
      exowattPinnedBotRows(["b", "a"], [bot("a"), bot("b")], [waiting("a")]).map((row) => [
        row.bot.id,
        row.attentionCount,
      ]),
    ).toEqual([
      ["b", 0],
      ["a", 1],
    ]);
  });
});

describe("exowatt failed chat retry target", () => {
  it("reads the thread a failed start left behind, and nothing from other failures", () => {
    expect(exowattFailedChatThreadId({ reason: "boom", threadId: "thr_1" })).toBe("thr_1");
    expect(exowattFailedChatThreadId({ reason: "boom" })).toBeNull();
    expect(exowattFailedChatThreadId({ threadId: "" })).toBeNull();
    expect(exowattFailedChatThreadId(new Error("offline"))).toBeNull();
  });
});
