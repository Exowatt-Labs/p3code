// Exowatt distro: direct APNs pushes from this server to registered iPhones, leveled on the
// attention scale (1 Silent, 2 Glance, 3 Normal, 4 Needs you, 5 Urgent). The server decides,
// logs and sends; nothing leaves the machine until an APNs key is configured.
import * as Schema from "effect/Schema";

import { IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ExowattPushLevel = Schema.Literals([1, 2, 3, 4, 5]);
export type ExowattPushLevel = typeof ExowattPushLevel.Type;

export const ExowattPushApnsEnvironment = Schema.Literals(["sandbox", "production"]);
export type ExowattPushApnsEnvironment = typeof ExowattPushApnsEnvironment.Type;

/** Push types with a default level; any other type is level 1. */
export const ExowattPushType = Schema.Literals([
  "waiting_for_input",
  "waiting_for_approval",
  "failed",
  "completed",
  "agent_notify",
]);
export type ExowattPushType = typeof ExowattPushType.Type;

export const ExowattPushAction = Schema.Literals(["send", "hold", "suppress"]);
export type ExowattPushAction = typeof ExowattPushAction.Type;

export const ExowattPushLevelChange = Schema.Literals(["quieter", "louder", "mute", "reset"]);
export type ExowattPushLevelChange = typeof ExowattPushLevelChange.Type;

export const ExowattPushOverrideScope = Schema.Literals(["type", "project", "thread"]);
export type ExowattPushOverrideScope = typeof ExowattPushOverrideScope.Type;

export class ExowattPushError extends Schema.TaggedError<ExowattPushError>()("ExowattPushError", {
  operation: Schema.String,
  reason: Schema.String,
}) {
  override get message(): string {
    return `Push ${this.operation} failed: ${this.reason}`;
  }
}

// ── Device registration (WebSocket RPC) ───────────────────────────────

export const ExowattPushRegisterDeviceInput = Schema.Struct({
  /** Stable per app install; a new token for the same device replaces the old one. */
  deviceId: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  apnsToken: TrimmedNonEmptyString.check(Schema.isPattern(/^[0-9a-fA-F]{32,200}$/)),
  bundleId: TrimmedNonEmptyString,
  apnsEnvironment: ExowattPushApnsEnvironment,
  /** The device's own switch (OS permission or the app's toggle). */
  enabled: Schema.optional(Schema.Boolean),
});
export type ExowattPushRegisterDeviceInput = typeof ExowattPushRegisterDeviceInput.Type;

export const ExowattPushUnregisterDeviceInput = Schema.Struct({
  deviceId: TrimmedNonEmptyString,
});
export type ExowattPushUnregisterDeviceInput = typeof ExowattPushUnregisterDeviceInput.Type;

export const ExowattPushDeviceResult = Schema.Struct({
  deviceId: TrimmedNonEmptyString,
  /** False until this server has an APNs key: registered devices get nothing until then. */
  configured: Schema.Boolean,
});
export type ExowattPushDeviceResult = typeof ExowattPushDeviceResult.Type;

// ── Push log ──────────────────────────────────────────────────────────

export const ExowattPushLogEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  createdAt: IsoDateTime,
  type: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  projectId: Schema.NullOr(Schema.String),
  level: ExowattPushLevel,
  action: ExowattPushAction,
  reason: Schema.String,
  title: Schema.String,
  body: Schema.String,
  /** Delivery summary for sent pushes, e.g. "1/1 delivered". */
  delivery: Schema.NullOr(Schema.String),
});
export type ExowattPushLogEntry = typeof ExowattPushLogEntry.Type;

export const ExowattPushLogInput = Schema.Struct({
  threadId: Schema.optional(ThreadId),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
});
export type ExowattPushLogInput = typeof ExowattPushLogInput.Type;

export const ExowattPushLogResult = Schema.Struct({
  entries: Schema.Array(ExowattPushLogEntry),
});
export type ExowattPushLogResult = typeof ExowattPushLogResult.Type;

// ── Levels (MCP `set_push_level` and the same RPC) ─────────────────────

const levelTarget = (description: string) =>
  Schema.optional(TrimmedNonEmptyString.annotate({ description }));

export const SetPushLevelInput = Schema.Struct({
  type: Schema.optional(
    ExowattPushType.annotate({
      description:
        "Push type to change: waiting_for_input, waiting_for_approval, failed, completed or agent_notify (pushes sent with notify).",
    }),
  ),
  project: levelTarget("Project id whose pushes move together."),
  thread: levelTarget("Thread id whose pushes move together."),
  change: Schema.optional(
    ExowattPushLevelChange.annotate({
      description:
        "quieter/louder: one level down/up. mute: level 1 (louder unmutes). reset: back to default.",
    }),
  ),
});
export type SetPushLevelInput = typeof SetPushLevelInput.Type;

export const ExowattPushTypeLevel = Schema.Struct({
  type: ExowattPushType,
  defaultLevel: ExowattPushLevel,
  level: ExowattPushLevel,
});

export const ExowattPushOverride = Schema.Struct({
  scope: ExowattPushOverrideScope,
  key: Schema.String,
  delta: Schema.Int,
  muted: Schema.Boolean,
});
export type ExowattPushOverride = typeof ExowattPushOverride.Type;

export const SetPushLevelResult = Schema.Struct({
  types: Schema.Array(ExowattPushTypeLevel),
  overrides: Schema.Array(ExowattPushOverride),
  /** Pushes per local day at a level; levels without an entry are uncapped. */
  dailyCaps: Schema.Array(Schema.Struct({ level: ExowattPushLevel, max: Schema.Int })),
  quietHours: Schema.Struct({ start: Schema.Int, end: Schema.Int, timeZone: Schema.String }),
  levels: Schema.Array(Schema.Struct({ level: ExowattPushLevel, name: Schema.String })),
});
export type SetPushLevelResult = typeof SetPushLevelResult.Type;

// ── MCP `notify` ───────────────────────────────────────────────────────

export const NotifyInput = Schema.Struct({
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(80)).annotate({
    description:
      "'<emoji> <what changed> → <what the user does>', under 40 characters; leave out the → part when nothing is needed.",
  }),
  body: TrimmedNonEmptyString.check(Schema.isMaxLength(300)).annotate({
    description: "One line.",
  }),
  level: Schema.optional(
    ExowattPushLevel.annotate({
      description:
        "1 Silent, 2 Glance (log only), 3 Normal (quiet, 3/day), 4 Needs you (sound). Pick the lowest that works; it can only lower the agent_notify level (default 4), never raise it.",
    }),
  ),
  threadId: Schema.optional(
    ThreadId.annotate({
      description: "The thread the push opens. Defaults to the calling thread.",
    }),
  ),
});
export type NotifyInput = typeof NotifyInput.Type;

export const NotifyResult = Schema.Struct({
  action: ExowattPushAction,
  level: ExowattPushLevel,
  reason: Schema.String,
});
export type NotifyResult = typeof NotifyResult.Type;

export class ExowattPushToolError extends Schema.TaggedError<ExowattPushToolError>()(
  "ExowattPushToolError",
  {
    tool: Schema.Literals(["notify", "set_push_level"]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `${this.tool} failed: ${this.detail}`;
  }
}
