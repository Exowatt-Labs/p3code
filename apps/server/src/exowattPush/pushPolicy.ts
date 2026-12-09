// exowatt: the push policy, a pure function from (event, prefs, history, presence, now) to one
// decision. It implements the attention scale; `ExowattPush` feeds it and acts on the result.
import type {
  ExowattPushAction,
  ExowattPushLevel,
  ExowattPushLevelChange,
  ExowattPushType,
} from "@t3tools/contracts";

export const PUSH_LEVEL_NAMES: Readonly<Record<ExowattPushLevel, string>> = {
  1: "Silent",
  2: "Glance",
  3: "Normal",
  4: "Needs you",
  5: "Urgent",
};

export const DEFAULT_TYPE_LEVELS: Readonly<Record<ExowattPushType, ExowattPushLevel>> = {
  waiting_for_input: 4,
  waiting_for_approval: 4,
  failed: 3,
  completed: 2,
  agent_notify: 4,
};

/** Sent pushes per local day; level 5 past its cap still goes, as level 4. */
export const DAILY_CAPS: ReadonlyArray<{ readonly level: ExowattPushLevel; readonly max: number }> =
  [
    { level: 3, max: 3 },
    { level: 5, max: 1 },
  ];

const PRESENCE_WINDOW_MS = 2 * 60 * 1_000;
const MAX_TITLE_CHARS = 39;
const MAX_BODY_CHARS = 120;

export interface QuietHours {
  /** Local hour [0, 24) the quiet window starts. */
  readonly start: number;
  /** Local hour [0, 24) it ends; a start after end wraps past midnight. */
  readonly end: number;
  readonly timeZone: string;
}

export const DEFAULT_QUIET_HOURS: QuietHours = { start: 23, end: 8, timeZone: "America/New_York" };

export interface PushOverride {
  readonly delta: number;
  readonly muted: boolean;
}

export interface PushPrefs {
  readonly type: Readonly<Record<string, PushOverride>>;
  readonly project: Readonly<Record<string, PushOverride>>;
  readonly thread: Readonly<Record<string, PushOverride>>;
  readonly quietHours: QuietHours | null;
}

export const EMPTY_PUSH_PREFS: PushPrefs = {
  type: {},
  project: {},
  thread: {},
  quietHours: DEFAULT_QUIET_HOURS,
};

export interface PushEvent {
  readonly type: string;
  readonly environmentId: string;
  readonly threadId: string | null;
  readonly projectId: string | null;
  /** A sender's own level: it can only lower the type's level. */
  readonly senderLevel?: ExowattPushLevel | undefined;
  /** Same key as the thread's last decision = the same transition, never pushed twice. */
  readonly dedupeKey: string | null;
  readonly title: string;
  readonly body: string;
  readonly deepLink: string;
}

export interface PushHistoryEntry {
  readonly threadId: string | null;
  readonly dedupeKey: string | null;
  readonly action: ExowattPushAction;
  readonly level: ExowattPushLevel;
  readonly createdAtMs: number;
}

export interface ApnsAlertPayload {
  readonly aps: {
    readonly alert: { readonly title: string; readonly body: string };
    readonly "interruption-level": "passive" | "active" | "time-sensitive";
    readonly sound?: "default";
    readonly "thread-id"?: string;
  };
  /** Expo iOS exposes userInfo.body as notification.content.data (same shape as the relay's). */
  readonly body: {
    readonly environmentId: string;
    readonly threadId: string;
    readonly deepLink: string;
    readonly level: ExowattPushLevel;
  };
}

export interface PushDecision {
  readonly action: ExowattPushAction;
  readonly level: ExowattPushLevel;
  readonly reason: string;
  readonly title: string;
  readonly body: string;
  /** Without apns-topic: the sender adds it. Null unless action is send. */
  readonly headers: Readonly<Record<string, string>> | null;
  readonly payload: ApnsAlertPayload | null;
}

export interface DecidePushInput {
  readonly event: PushEvent;
  readonly prefs: PushPrefs;
  /** Oldest first; on a timestamp tie the later entry is the newer. */
  readonly history: ReadonlyArray<PushHistoryEntry>;
  /** When any client last opened the event's thread. */
  readonly threadVisitedAtMs: number | null;
  readonly nowMs: number;
}

const clampLevel = (level: number): ExowattPushLevel =>
  Math.min(5, Math.max(1, Math.round(level))) as ExowattPushLevel;

export const defaultLevelFor = (type: string): ExowattPushLevel =>
  Object.hasOwn(DEFAULT_TYPE_LEVELS, type) ? DEFAULT_TYPE_LEVELS[type as ExowattPushType] : 1;

/** The type's level after the user's type, project and thread overrides; any mute wins. */
export function resolveUserLevel(
  event: Pick<PushEvent, "type" | "projectId" | "threadId">,
  prefs: PushPrefs,
): ExowattPushLevel {
  const overrides = [
    prefs.type[event.type],
    event.projectId === null ? undefined : prefs.project[event.projectId],
    event.threadId === null ? undefined : prefs.thread[event.threadId],
  ].filter((override) => override !== undefined);
  if (overrides.some((override) => override.muted)) return 1;
  return clampLevel(
    overrides.reduce<number>(
      (level, override) => level + override.delta,
      defaultLevelFor(event.type),
    ),
  );
}

/** The next stored override after a change; undefined removes it. */
export function applyLevelChange(
  current: PushOverride | undefined,
  change: ExowattPushLevelChange,
): PushOverride | undefined {
  const delta = current?.delta ?? 0;
  switch (change) {
    case "reset":
      return undefined;
    case "mute":
      return { delta, muted: true };
    case "louder":
      if (current?.muted) return delta === 0 ? undefined : { delta, muted: false };
      return normalize(Math.min(4, delta + 1));
    case "quieter":
      return current?.muted ? current : normalize(Math.max(-4, delta - 1));
  }
}

const normalize = (delta: number): PushOverride | undefined =>
  delta === 0 ? undefined : { delta, muted: false };

function localParts(nowMs: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(nowMs);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return { day: `${part("year")}-${part("month")}-${part("day")}`, hour: Number(part("hour")) };
}

export function isQuietHour(nowMs: number, quietHours: QuietHours | null): boolean {
  if (quietHours === null || quietHours.start === quietHours.end) return false;
  const { hour } = localParts(nowMs, quietHours.timeZone);
  return quietHours.start < quietHours.end
    ? hour >= quietHours.start && hour < quietHours.end
    : hour >= quietHours.start || hour < quietHours.end;
}

/** Truncate to `max` characters (code points, so an emoji counts once) with an ellipsis. */
function truncateChars(value: string, max: number): string {
  const chars = [...value.trim()];
  return chars.length <= max
    ? chars.join("")
    : `${chars
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`;
}

/** `<emoji> <what changed> → <what the user does>`, under 40 characters; the subject gives way first. */
export function formatPushTitle(input: {
  readonly emoji: string;
  readonly subject: string;
  readonly changed?: string;
  readonly action?: string;
}): string {
  const suffix = `${input.changed ? ` ${input.changed}` : ""}${input.action ? ` → ${input.action}` : ""}`;
  const room = MAX_TITLE_CHARS - [...`${input.emoji} `].length - [...suffix].length;
  return `${input.emoji} ${truncateChars(input.subject, Math.max(room, 4))}${suffix}`;
}

const INTERRUPTION: Readonly<Record<3 | 4 | 5, "passive" | "active" | "time-sensitive">> = {
  3: "passive",
  4: "active",
  5: "time-sensitive",
};

function apnsRequest(event: PushEvent, level: 3 | 4 | 5, title: string, body: string) {
  const headers: Record<string, string> = {
    "apns-push-type": "alert",
    // Priority 5 lets iOS batch a passive push for power.
    "apns-priority": level === 3 ? "5" : "10",
    ...(event.threadId === null ? {} : { "apns-collapse-id": event.threadId.slice(0, 64) }),
  };
  const payload: ApnsAlertPayload = {
    aps: {
      alert: { title, body },
      "interruption-level": INTERRUPTION[level],
      ...(level >= 4 ? { sound: "default" as const } : {}),
      ...(event.threadId === null
        ? {}
        : { "thread-id": `${event.environmentId}/${event.threadId}` }),
    },
    body: {
      environmentId: event.environmentId,
      threadId: event.threadId ?? "",
      deepLink: event.deepLink,
      level,
    },
  };
  return { headers, payload };
}

export function decidePush(input: DecidePushInput): PushDecision {
  const { event, prefs, history, nowMs } = input;
  const title = truncateChars(event.title, MAX_TITLE_CHARS);
  const body = truncateChars(event.body.replace(/\s+/g, " "), MAX_BODY_CHARS);
  const userLevel = resolveUserLevel(event, prefs);
  const level =
    event.senderLevel === undefined
      ? userLevel
      : clampLevel(Math.min(userLevel, event.senderLevel));
  const decide = (
    action: ExowattPushAction,
    reason: string,
    sendLevel: ExowattPushLevel = level,
  ): PushDecision => {
    if (action !== "send" || sendLevel < 3) {
      return { action, level: sendLevel, reason, title, body, headers: null, payload: null };
    }
    return {
      action,
      level: sendLevel,
      reason,
      title,
      body,
      ...apnsRequest(event, sendLevel as 3 | 4 | 5, title, body),
    };
  };

  if (event.dedupeKey !== null && event.threadId !== null) {
    const last = history
      .filter((entry) => entry.threadId === event.threadId)
      .reduce<PushHistoryEntry | null>(
        (latest, entry) =>
          latest === null || entry.createdAtMs >= latest.createdAtMs ? entry : latest,
        null,
      );
    if (last?.dedupeKey === event.dedupeKey)
      return decide("suppress", "already decided this change");
  }
  if (level === 1) return decide("suppress", "level 1: silent");
  if (level === 2) return decide("suppress", "level 2: feed only");
  if (
    event.threadId !== null &&
    input.threadVisitedAtMs !== null &&
    nowMs - input.threadVisitedAtMs < PRESENCE_WINDOW_MS
  ) {
    return decide("suppress", "thread open in the last 2 min");
  }

  const timeZone = prefs.quietHours?.timeZone ?? DEFAULT_QUIET_HOURS.timeZone;
  const today = localParts(nowMs, timeZone).day;
  const sentTodayAt = (atLevel: ExowattPushLevel) =>
    history.filter(
      (entry) =>
        entry.action === "send" &&
        entry.level === atLevel &&
        localParts(entry.createdAtMs, timeZone).day === today,
    ).length;
  const capFor = (atLevel: ExowattPushLevel) =>
    DAILY_CAPS.find((cap) => cap.level === atLevel)?.max ?? Number.POSITIVE_INFINITY;

  if (level === 5 && sentTodayAt(5) < capFor(5)) return decide("send", "level 5: urgent");
  // Past its cap an urgent push is a needs-you push, quiet hours included.
  const sendLevel = level === 5 ? 4 : level;
  const note = level === 5 ? " (level 5 cap reached)" : "";
  if (isQuietHour(nowMs, prefs.quietHours)) return decide("hold", `quiet hours${note}`, sendLevel);
  if (sentTodayAt(sendLevel) >= capFor(sendLevel)) {
    return decide("suppress", `level ${sendLevel} cap of ${capFor(sendLevel)}/day reached`);
  }
  return decide(
    "send",
    `level ${sendLevel}: ${PUSH_LEVEL_NAMES[sendLevel].toLowerCase()}${note}`,
    sendLevel,
  );
}
