// Exowatt distro: thread signals, the experimental Orchestrator's report lane.
//
// Any agent can raise a one-line signal on its own thread at any step: green
// (something got done), yellow (it needs the user: a sign-in, a hands-on task,
// a question it could not answer) or red (an error). The Orchestrator tab and
// the orchestrator agent read every thread's open signals instead of reading
// each thread's last message. Acking a signal closes it.
import * as Schema from "effect/Schema";

import { IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** What a signal reports. `ui` is a generated panel (`t3_ui_render`), not a status. */
export const ExowattThreadSignalLane = Schema.Literals(["green", "yellow", "red", "ui"]);
export type ExowattThreadSignalLane = typeof ExowattThreadSignalLane.Type;
export const ExowattThreadStatusLane = Schema.Literals(["green", "yellow", "red"]);

const MAX_TITLE_CHARS = 200;
const MAX_DETAIL_CHARS = 4000;
const MAX_LINK_CHARS = 2048;
const MAX_LINKS = 10;

const SignalTitle = TrimmedNonEmptyString.check(Schema.isMaxLength(MAX_TITLE_CHARS));
const SignalDetail = TrimmedNonEmptyString.check(Schema.isMaxLength(MAX_DETAIL_CHARS));
const SignalLinks = Schema.Array(
  TrimmedNonEmptyString.check(Schema.isMaxLength(MAX_LINK_CHARS)),
).check(Schema.isMaxLength(MAX_LINKS));

export const ExowattThreadSignal = Schema.Struct({
  id: TrimmedNonEmptyString,
  threadId: ThreadId,
  lane: ExowattThreadSignalLane,
  title: SignalTitle,
  detail: Schema.NullOr(SignalDetail),
  links: SignalLinks,
  /** The panel a `ui` signal renders. */
  // Unknown on the wire so a client with an older catalog still gets the
  // signal; GenUiView parses it with parseGenUiSpec before rendering.
  ui: Schema.NullOr(Schema.Unknown),
  createdAt: IsoDateTime,
  ackedAt: Schema.NullOr(IsoDateTime),
});
export type ExowattThreadSignal = typeof ExowattThreadSignal.Type;

/** Every open (unacked) signal in the environment, oldest first. */
export const ExowattThreadSignalsSnapshot = Schema.Struct({
  signals: Schema.Array(ExowattThreadSignal),
});
export type ExowattThreadSignalsSnapshot = typeof ExowattThreadSignalsSnapshot.Type;

export const ExowattThreadSignalsSubscribeInput = Schema.Struct({});
export type ExowattThreadSignalsSubscribeInput = typeof ExowattThreadSignalsSubscribeInput.Type;

/** Ack by ids, or every open signal of one thread. At least one is required. */
export const ExowattThreadSignalsAckInput = Schema.Struct({
  ids: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  threadId: Schema.optional(ThreadId),
});
export type ExowattThreadSignalsAckInput = typeof ExowattThreadSignalsAckInput.Type;

export const ExowattThreadSignalsAckResult = Schema.Struct({ acked: Schema.Number });
export type ExowattThreadSignalsAckResult = typeof ExowattThreadSignalsAckResult.Type;

export class ExowattThreadSignalsError extends Schema.TaggedError<ExowattThreadSignalsError>()(
  "ExowattThreadSignalsError",
  {
    operation: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Thread signals ${this.operation} failed: ${this.reason}`;
  }
}

// ── MCP: `t3_signal_emit`, `t3_thread_signals`, `t3_signal_ack` ──────────

export const ThreadSignalEmitInput = Schema.Struct({
  lane: ExowattThreadStatusLane.annotate({
    description:
      "green: something got done (a deliverable, a finished step). yellow: the user must act (a sign-in or unlock, a hands-on task on one of their machines, an important question you could not answer yourself). red: an error you could not recover from.",
  }),
  title: SignalTitle.annotate({
    description: "One crisp line the user reads at a glance, e.g. 'PR #42 merged, deploy green'.",
  }),
  detail: Schema.optional(
    SignalDetail.annotate({ description: "Optional extra context: the exact click path, error…" }),
  ),
  links: Schema.optional(
    SignalLinks.annotate({ description: "Optional URLs (PRs, pages, p3://thread links)." }),
  ),
  threadId: Schema.optional(
    ThreadId.annotate({
      description:
        "Only for callers outside a thread (`t3 agent token`). Agents in a thread omit it: the signal goes on the calling thread.",
    }),
  ),
});
export type ThreadSignalEmitInput = typeof ThreadSignalEmitInput.Type;

export const ThreadSignalEmitResult = Schema.Struct({ signal: ExowattThreadSignal });
export type ThreadSignalEmitResult = typeof ThreadSignalEmitResult.Type;

export const ThreadSignalsListInput = Schema.Struct({
  threadId: Schema.optional(
    ThreadId.annotate({ description: "Only this thread's signals. Omit for every thread." }),
  ),
  lane: Schema.optional(ExowattThreadSignalLane),
  includeAcked: Schema.optional(
    Schema.Boolean.annotate({ description: "Also return acked signals (newest 200)." }),
  ),
});
export type ThreadSignalsListInput = typeof ThreadSignalsListInput.Type;

export const ThreadSignalsListResult = Schema.Struct({
  signals: Schema.Array(ExowattThreadSignal),
});
export type ThreadSignalsListResult = typeof ThreadSignalsListResult.Type;

export const ThreadSignalAckInput = Schema.Struct({
  ids: Schema.optional(
    Schema.Array(TrimmedNonEmptyString).annotate({ description: "Signal ids to ack." }),
  ),
  threadId: Schema.optional(
    ThreadId.annotate({ description: "Ack every open signal of this thread." }),
  ),
});
export type ThreadSignalAckInput = typeof ThreadSignalAckInput.Type;

export const ThreadSignalAckResult = ExowattThreadSignalsAckResult;
export type ThreadSignalAckResult = ExowattThreadSignalsAckResult;

export const ThreadUiRenderInput = Schema.Struct({
  title: SignalTitle.annotate({ description: "One line naming the panel, e.g. 'Weekend plan'." }),
  spec: Schema.Unknown.annotate({
    description:
      'A json-render flat spec: {"root":"id","elements":{"id":{"type":"Grid","props":{...},"children":["id2"]}}}. ' +
      "Containers (only these take children): Stack{direction?:row|column}, Card{title?,description?} (a titled Card is a section with a colored header band; a lane emoji or word in the title picks its color), Grid{cols?:1-6} (equal columns, equal heights), Tabs{tabs:[label]} and Accordion{items:[{title,hint?,open?}]} (children[i] is tab/item i). " +
      "Leaves: Heading{text}, Text{content,muted?}, Badge{label,lane?}, Metric{label,value,hint?,delta?,trend?:up|down|flat,lane?,spark?:[n]}, Kpis{items:[Metric]}, Progress{label,value,max?,hint?,lane?}, Gauge{label,value,max?,unit?,hint?,lane?}, Chart{kind:bar|line|area|donut,title?,labels:[s],series:[{name,values:[n],lane?}],unit?}, Table{columns:[{key,label}],rows:[{key:value}]}, " +
      'Schedule or Calendar{title?,startHour?,endHour?,days:[{label,blocks:[{start:"HH:MM",end:"HH:MM",title,detail?,lane?,threadId?,url?}]}]}, ActionList{items:Rows}, Kanban{lanes:[{title,lane?,items:Rows}]}, Choice{question,pick:{title,why,price?,url?,imageUrl?},runnerUp?:{title,why?,url?},confirm:Action}, Timeline{steps:[{title,status:done|active|todo|failed,at?,detail?}]}, ' +
      "LinkCard{title,url,subtitle?,kind?:map|link|pr|doc}, Map{title,lat,lng,zoom?,subtitle?,url?}, ImageTiles or Gallery{images:[{url,caption?,href?}],layout?:grid|strip}, Form{threadId,title?,intro?,submitLabel?,fields:[{name,label,kind:text|textarea|number|date|select|toggle,options?,placeholder?,default?,required?}],template?} (submit sends the answers to threadId; {name} in template is replaced), " +
      "Callout{title,body?,lane?,actions?}, Person{name,role?,avatarUrl?,detail?,status?,lane?,actions?}, Code{code,language?,title?,diff?}, Signals{lane?,threadIds?} (live open signals), Html{html,height?,title?} (one-off visual in a sandboxed iframe: no network, no app access, theme colors as CSS vars --bg --fg --muted --card --border --accent --green --yellow --red). " +
      'Rows: an array of {title,detail?,snippet?,lane?,threadId?,actions?} or {"$thread":id,title?,detail?,actions?} (live title, lane, snippet and default actions), or {"$signals":{lane?,threadIds?,limit?}} (a live row per open signal). Metric value may be {"$signals":{lane?}} for a live count. ' +
      "lane: green|yellow|red|info|neutral. Action: {label,action:open_thread|settle_thread|ack_signal|send_message|open_url|quick_prompt|push_thread|say_yes|snooze_thread|restart_thread|interrupt_thread,threadId?,signalId?,text?,url?,primary?}. URLs must be http(s).",
  }),
  threadId: Schema.optional(
    ThreadId.annotate({ description: "Only for callers outside a thread; agents omit it." }),
  ),
});
export type ThreadUiRenderInput = typeof ThreadUiRenderInput.Type;

export class ThreadSignalsToolError extends Schema.TaggedError<ThreadSignalsToolError>()(
  "ThreadSignalsToolError",
  {
    tool: Schema.Literals(["t3_signal_emit", "t3_thread_signals", "t3_signal_ack", "t3_ui_render"]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `${this.tool} failed: ${this.detail}`;
  }
}
