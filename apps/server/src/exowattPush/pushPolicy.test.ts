import { describe, expect, it } from "@effect/vitest";

import {
  applyLevelChange,
  decidePush,
  DEFAULT_QUIET_HOURS,
  EMPTY_PUSH_PREFS,
  formatPushTitle,
  isQuietHour,
  type PushEvent,
  type PushHistoryEntry,
  type PushPrefs,
  resolveUserLevel,
} from "./pushPolicy.ts";

// 2026-12-08 15:00 New York (EST, UTC-5): outside quiet hours.
const AFTERNOON = Date.parse("2026-12-08T20:00:00Z");
// 2026-12-08 02:00 New York: inside quiet hours.
const NIGHT = Date.parse("2026-12-08T07:00:00Z");
const MINUTE = 60_000;

const event = (overrides: Partial<PushEvent> = {}): PushEvent => ({
  type: "waiting_for_input",
  environmentId: "env-1",
  threadId: "thread-1",
  projectId: "project-1",
  dedupeKey: "waiting_for_input:run-1",
  title: "🙋 Fix login → reply",
  body: "Which provider should I use?",
  deepLink: "/threads/env-1/thread-1",
  ...overrides,
});

const sent = (
  level: PushHistoryEntry["level"],
  atMs: number,
  threadId = "other",
): PushHistoryEntry => ({
  threadId,
  dedupeKey: `k-${atMs}`,
  action: "send",
  level,
  createdAtMs: atMs,
});

const prefs = (overrides: Partial<PushPrefs> = {}): PushPrefs => ({
  ...EMPTY_PUSH_PREFS,
  ...overrides,
});

const decide = (
  input: {
    event?: PushEvent;
    prefs?: PushPrefs;
    history?: ReadonlyArray<PushHistoryEntry>;
    visitedAt?: number | null;
    now?: number;
  } = {},
) =>
  decidePush({
    event: input.event ?? event(),
    prefs: input.prefs ?? prefs(),
    history: input.history ?? [],
    threadVisitedAtMs: input.visitedAt ?? null,
    nowMs: input.now ?? AFTERNOON,
  });

describe("default levels", () => {
  it.each([
    ["waiting_for_input", "send", 4],
    ["waiting_for_approval", "send", 4],
    ["failed", "send", 3],
    ["completed", "suppress", 2],
    ["running", "suppress", 1],
    ["anything_else", "suppress", 1],
  ] as const)("%s → %s at level %i", (type, action, level) => {
    const decision = decide({ event: event({ type }) });
    expect([decision.action, decision.level]).toEqual([action, level]);
  });

  it("level 2 is feed only and level 1 silent, with no APNs request", () => {
    expect(decide({ event: event({ type: "completed" }) })).toMatchObject({
      reason: "level 2: feed only",
      headers: null,
      payload: null,
    });
    expect(decide({ event: event({ type: "running" }) }).reason).toBe("level 1: silent");
  });
});

describe("APNs request per level", () => {
  it("level 3 is passive, silent, low priority", () => {
    const decision = decide({ event: event({ type: "failed" }) });
    expect(decision.payload?.aps["interruption-level"]).toBe("passive");
    expect(decision.payload?.aps.sound).toBeUndefined();
    expect(decision.headers?.["apns-priority"]).toBe("5");
  });

  it("level 4 is active with sound and collapses per thread", () => {
    const decision = decide();
    expect(decision.payload?.aps).toMatchObject({
      "interruption-level": "active",
      sound: "default",
      "thread-id": "env-1/thread-1",
    });
    expect(decision.headers).toMatchObject({
      "apns-push-type": "alert",
      "apns-priority": "10",
      "apns-collapse-id": "thread-1",
    });
    expect(decision.payload?.body).toEqual({
      environmentId: "env-1",
      threadId: "thread-1",
      deepLink: "/threads/env-1/thread-1",
      level: 4,
    });
  });

  it("level 5 is time-sensitive", () => {
    const decision = decide({
      prefs: prefs({ type: { waiting_for_input: { delta: 1, muted: false } } }),
    });
    expect([decision.level, decision.payload?.aps["interruption-level"]]).toEqual([
      5,
      "time-sensitive",
    ]);
  });

  it("a push without a thread has no collapse id", () => {
    const decision = decide({ event: event({ threadId: null, dedupeKey: null }) });
    expect(decision.action).toBe("send");
    expect(decision.headers?.["apns-collapse-id"]).toBeUndefined();
  });
});

describe("overrides", () => {
  it("only user overrides raise; a sender level can only lower", () => {
    const loud = event({ type: "agent_notify", senderLevel: 5 });
    expect(decide({ event: loud }).level).toBe(4);
    expect(decide({ event: event({ type: "agent_notify", senderLevel: 3 }) }).level).toBe(3);
    const raised = prefs({ type: { agent_notify: { delta: 1, muted: false } } });
    expect(decide({ event: loud, prefs: raised }).level).toBe(5);
  });

  it("type, project and thread overrides add up and clamp to 1..5", () => {
    const stacked = prefs({
      type: { failed: { delta: 1, muted: false } },
      project: { "project-1": { delta: 1, muted: false } },
      thread: { "thread-1": { delta: 1, muted: false } },
    });
    expect(resolveUserLevel(event({ type: "failed" }), stacked)).toBe(5);
    const quiet = prefs({ project: { "project-1": { delta: -4, muted: false } } });
    expect(resolveUserLevel(event(), quiet)).toBe(1);
  });

  it("a mute at any scope wins", () => {
    const muted = prefs({
      type: { waiting_for_input: { delta: 1, muted: false } },
      thread: { "thread-1": { delta: 0, muted: true } },
    });
    expect(decide({ prefs: muted })).toMatchObject({ action: "suppress", level: 1 });
    // The mute is per thread: another thread in the project still pushes.
    expect(decide({ prefs: muted, event: event({ threadId: "thread-2" }) }).action).toBe("send");
  });

  it.each([
    [undefined, "quieter", { delta: -1, muted: false }],
    [undefined, "louder", { delta: 1, muted: false }],
    [{ delta: 1, muted: false }, "quieter", undefined],
    [{ delta: 4, muted: false }, "louder", { delta: 4, muted: false }],
    [{ delta: -4, muted: false }, "quieter", { delta: -4, muted: false }],
    [{ delta: 1, muted: false }, "mute", { delta: 1, muted: true }],
    [{ delta: 0, muted: true }, "louder", undefined],
    [{ delta: 2, muted: true }, "louder", { delta: 2, muted: false }],
    [{ delta: 0, muted: true }, "quieter", { delta: 0, muted: true }],
    [{ delta: 2, muted: true }, "reset", undefined],
  ] as const)("%j %s → %j", (current, change, next) => {
    expect(applyLevelChange(current, change)).toEqual(next);
  });
});

describe("caps", () => {
  it("level 3 sends 3 a local day, then goes to the feed", () => {
    const failed = event({ type: "failed" });
    const three = [1, 2, 3].map((hour) => sent(3, AFTERNOON - hour * 60 * MINUTE));
    expect(decide({ event: failed, history: three.slice(0, 2) }).action).toBe("send");
    expect(decide({ event: failed, history: three })).toMatchObject({
      action: "suppress",
      reason: "level 3 cap of 3/day reached",
    });
  });

  it("the cap resets at local midnight, not after 24 hours", () => {
    // Three level-3 sends late yesterday (New York) do not count today.
    const yesterday = Date.parse("2026-12-08T04:30:00Z"); // 23:30 Dec 7 New York
    const history = [sent(3, yesterday), sent(3, yesterday + 1), sent(3, yesterday + 2)];
    expect(decide({ event: event({ type: "failed" }), history }).action).toBe("send");
  });

  it("other levels do not use up level 3's cap", () => {
    const history = [
      sent(4, AFTERNOON - MINUTE),
      sent(4, AFTERNOON - 2 * MINUTE),
      sent(4, AFTERNOON - 3 * MINUTE),
    ];
    expect(decide({ event: event({ type: "failed" }), history }).action).toBe("send");
  });

  it("level 5 sends once a day, then as level 4", () => {
    const urgent = prefs({ type: { waiting_for_input: { delta: 1, muted: false } } });
    const history = [sent(5, AFTERNOON - 60 * MINUTE)];
    const decision = decide({ prefs: urgent, history });
    expect([decision.action, decision.level, decision.reason]).toEqual([
      "send",
      4,
      "level 4: needs you (level 5 cap reached)",
    ]);
    expect(decision.payload?.aps["interruption-level"]).toBe("active");
  });
});

describe("quiet hours", () => {
  it.each([
    ["2026-12-08T03:59:00Z", false], // 22:59 New York
    ["2026-12-08T04:00:00Z", true], // 23:00
    ["2026-12-08T12:59:00Z", true], // 07:59
    ["2026-12-08T13:00:00Z", false], // 08:00
  ])("%s quiet: %s", (iso, quiet) => {
    expect(isQuietHour(Date.parse(iso), DEFAULT_QUIET_HOURS)).toBe(quiet);
  });

  it("follows daylight saving time", () => {
    // 2026-07-08 23:30 New York is EDT (UTC-4).
    expect(isQuietHour(Date.parse("2026-07-09T03:30:00Z"), DEFAULT_QUIET_HOURS)).toBe(true);
    expect(isQuietHour(Date.parse("2026-07-09T02:30:00Z"), DEFAULT_QUIET_HOURS)).toBe(false);
  });

  it("a window inside one day does not wrap", () => {
    const lunch = { start: 12, end: 13, timeZone: "UTC" };
    expect(isQuietHour(Date.parse("2026-12-08T12:30:00Z"), lunch)).toBe(true);
    expect(isQuietHour(Date.parse("2026-12-08T13:30:00Z"), lunch)).toBe(false);
  });

  it("holds levels 3 and 4 and lets level 5 through", () => {
    expect(decide({ now: NIGHT })).toMatchObject({
      action: "hold",
      reason: "quiet hours",
      headers: null,
    });
    expect(decide({ now: NIGHT, event: event({ type: "failed" }) }).action).toBe("hold");
    const urgent = prefs({ type: { waiting_for_input: { delta: 1, muted: false } } });
    expect(decide({ now: NIGHT, prefs: urgent })).toMatchObject({ action: "send", level: 5 });
  });

  it("a level 5 past its cap is held like a level 4", () => {
    const urgent = prefs({ type: { waiting_for_input: { delta: 1, muted: false } } });
    const decision = decide({ now: NIGHT, prefs: urgent, history: [sent(5, NIGHT - MINUTE)] });
    expect([decision.action, decision.level]).toEqual(["hold", 4]);
  });

  it("null quiet hours never hold", () => {
    expect(decide({ now: NIGHT, prefs: prefs({ quietHours: null }) }).action).toBe("send");
  });
});

describe("presence", () => {
  it("suppresses a thread opened in the last 2 minutes", () => {
    expect(decide({ visitedAt: AFTERNOON - MINUTE })).toMatchObject({
      action: "suppress",
      reason: "thread open in the last 2 min",
    });
    expect(decide({ visitedAt: AFTERNOON - 2 * MINUTE }).action).toBe("send");
  });

  it("presence beats level 5", () => {
    const urgent = prefs({ type: { waiting_for_input: { delta: 1, muted: false } } });
    expect(decide({ prefs: urgent, visitedAt: AFTERNOON - 10_000 }).action).toBe("suppress");
  });
});

describe("dedupe", () => {
  it("a thread's same transition is never pushed twice", () => {
    const history: PushHistoryEntry[] = [
      {
        threadId: "thread-1",
        dedupeKey: "waiting_for_input:run-1",
        action: "send",
        level: 4,
        createdAtMs: AFTERNOON - MINUTE,
      },
    ];
    expect(decide({ history })).toMatchObject({
      action: "suppress",
      reason: "already decided this change",
    });
  });

  it("a held transition is not pushed again either", () => {
    const history: PushHistoryEntry[] = [
      {
        threadId: "thread-1",
        dedupeKey: "waiting_for_input:run-1",
        action: "hold",
        level: 4,
        createdAtMs: NIGHT,
      },
    ];
    expect(decide({ history }).action).toBe("suppress");
  });

  it("a new phase or run on the thread pushes again", () => {
    const history: PushHistoryEntry[] = [
      {
        threadId: "thread-1",
        dedupeKey: "waiting_for_input:run-1",
        action: "send",
        level: 4,
        createdAtMs: AFTERNOON - 2 * MINUTE,
      },
      {
        threadId: "thread-1",
        dedupeKey: "failed:run-1",
        action: "send",
        level: 3,
        createdAtMs: AFTERNOON - MINUTE,
      },
    ];
    // The last decision was `failed`, so waiting again is a change.
    expect(decide({ history }).action).toBe("send");
    expect(
      decide({
        history: history.slice(0, 1),
        event: event({ dedupeKey: "waiting_for_input:run-2" }),
      }).action,
    ).toBe("send");
  });

  it("the same key on another thread is not a duplicate", () => {
    const history = [
      { ...sent(4, AFTERNOON - MINUTE, "thread-2"), dedupeKey: "waiting_for_input:run-1" },
    ];
    expect(decide({ history }).action).toBe("send");
  });
});

describe("titles", () => {
  it("formats '<emoji> <what changed> → <what the user does>' under 40 characters", () => {
    expect(formatPushTitle({ emoji: "🙋", subject: "Fix login", action: "reply" })).toBe(
      "🙋 Fix login → reply",
    );
    const long = formatPushTitle({
      emoji: "🔴",
      subject: "Refactor the whole persistence layer and migrations",
      changed: "failed",
      action: "check",
    });
    expect([...long].length).toBeLessThan(40);
    expect(long.endsWith("… failed → check")).toBe(true);
  });

  it("decisions truncate a sender's long title and multi-line body", () => {
    const decision = decide({
      event: event({ title: "📦 ".concat("x".repeat(60)), body: "line one\nline two" }),
    });
    expect([...decision.title].length).toBeLessThan(40);
    expect(decision.body).toBe("line one line two");
    expect(decision.payload?.aps.alert.title).toBe(decision.title);
  });
});
