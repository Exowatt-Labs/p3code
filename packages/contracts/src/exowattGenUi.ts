// Exowatt distro: generative UI for the experimental Orchestrator tab.
//
// An agent describes a small interface as a json-render style flat spec
// (`{ root, elements: { id: { type, props, children } } }`) built only from
// this catalog. The client renders each type with its own prebuilt
// component; nothing in a spec is ever executed. Buttons carry one of a few
// named actions (open, settle, ack, send a message, open a URL) that the
// client runs with the user's own permissions on click.
import * as Schema from "effect/Schema";

const Str = (max: number) => Schema.String.check(Schema.isMaxLength(max));
const Short = Str(200);
const Long = Str(2000);
const ids = <S extends Schema.Top>(item: S, max: number) =>
  Schema.Array(item).check(Schema.isMaxLength(max));

/** http(s) only, so a spec cannot smuggle `javascript:` or `data:` links. */
export const GenUiUrl = Str(2048).check(
  Schema.makeFilter((url) => /^https?:\/\//i.test(url) || "must be an http(s) URL"),
);

export const GenUiLane = Schema.Literals(["green", "yellow", "red", "info", "neutral"]);
export type GenUiLane = typeof GenUiLane.Type;

export const GenUiAction = Schema.Struct({
  label: Short,
  action: Schema.Literals([
    "open_thread",
    "settle_thread",
    "ack_signal",
    "send_message",
    "open_url",
    // Thread controls, all on `threadId`: open the quick-reply box, send the
    // "finish it" nudge, snooze it, or interrupt a stuck turn.
    "quick_prompt",
    "push_thread",
    "snooze_thread",
    "interrupt_thread",
    // "Yes" sends `text` (default "Yes"); restart interrupts a stuck turn and
    // asks the thread to pick up where it left off.
    "say_yes",
    "restart_thread",
  ]),
  threadId: Schema.optional(Short),
  signalId: Schema.optional(Short),
  /** send_message: the user message to queue on `threadId`. */
  text: Schema.optional(Long),
  url: Schema.optional(GenUiUrl),
  primary: Schema.optional(Schema.Boolean),
});
export type GenUiAction = typeof GenUiAction.Type;

const Children = { children: Schema.optional(ids(Short, 40)) };
const el = <T extends string, P extends Schema.Struct.Fields>(type: T, props: P) =>
  Schema.Struct({ type: Schema.Literal(type), props: Schema.Struct(props), ...Children });

const HHMM = Str(5).check(
  Schema.makeFilter((value) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value) || "must be HH:MM"),
);

const Int = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));
const Num = Schema.Finite;
const opt = Schema.optional;

/**
 * Data binding: instead of copying a thread's state into the spec, a row can
 * be `{ "$thread": id }` (title, lane, snippet and actions filled live), and a
 * list can be `{ "$signals": { lane?, threadIds?, limit? } }` (one live row
 * per open signal). A Metric value can be `{ "$signals": … }` for the count.
 */
export const GenUiSignalsQuery = Schema.Struct({
  lane: opt(Schema.Literals(["green", "yellow", "red"])),
  threadIds: opt(ids(Short, 30)),
  limit: opt(Int(1, 30)),
});
export type GenUiSignalsQuery = typeof GenUiSignalsQuery.Type;
const SignalsBind = Schema.Struct({ $signals: GenUiSignalsQuery });
const ThreadBind = Schema.Struct({
  $thread: Short,
  title: opt(Short),
  detail: opt(Long),
  actions: opt(ids(GenUiAction, 3)),
});

export const GenUiRowItem = Schema.Struct({
  title: Short,
  detail: opt(Long),
  /** What the thread decided or did last; filled from `threadId` when omitted. */
  snippet: opt(Long),
  lane: opt(GenUiLane),
  threadId: opt(Short),
  actions: opt(ids(GenUiAction, 3)),
});
export type GenUiRowItem = typeof GenUiRowItem.Type;
export const GenUiRows = Schema.Union([
  ids(Schema.Union([GenUiRowItem, ThreadBind]), 20),
  SignalsBind,
]);
export type GenUiRows = typeof GenUiRows.Type;

const MetricProps = {
  label: Short,
  value: Schema.Union([Short, Num, SignalsBind]),
  hint: opt(Short),
  /** e.g. "+12%" or "-3"; `trend` picks its arrow, `lane` its color. */
  delta: opt(Short),
  trend: opt(Schema.Literals(["up", "down", "flat"])),
  lane: opt(GenUiLane),
  spark: opt(ids(Num, 40)),
};

const ScheduleProps = {
  title: opt(Short),
  startHour: opt(Int(0, 23)),
  endHour: opt(Int(1, 24)),
  days: ids(
    Schema.Struct({
      label: Short,
      blocks: ids(
        Schema.Struct({
          start: HHMM,
          end: HHMM,
          title: Short,
          detail: opt(Short),
          lane: opt(GenUiLane),
          threadId: opt(Short),
          url: opt(GenUiUrl),
        }),
        20,
      ),
    }),
    7,
  ),
};

const Image = Schema.Struct({ url: GenUiUrl, caption: opt(Short), href: opt(GenUiUrl) });

export const GenUiElement = Schema.Union([
  el("Stack", {
    direction: Schema.optional(Schema.Literals(["row", "column"])),
  }),
  el("Card", { title: Schema.optional(Short), description: Schema.optional(Long) }),
  el("Heading", { text: Short }),
  el("Text", { content: Long, muted: Schema.optional(Schema.Boolean) }),
  el("Badge", { label: Short, lane: Schema.optional(GenUiLane) }),
  el("Metric", MetricProps),
  el("Kpis", { items: ids(Schema.Struct(MetricProps), 6) }),
  el("Table", {
    columns: ids(Schema.Struct({ key: Short, label: Short }), 8),
    rows: ids(Schema.Record(Schema.String, Schema.Union([Short, Schema.Number])), 50),
  }),
  el("Schedule", ScheduleProps),
  // Same as Schedule: a week of days with timed blocks.
  el("Calendar", ScheduleProps),
  el("ActionList", { items: GenUiRows }),
  el("Choice", {
    question: Short,
    pick: Schema.Struct({
      title: Short,
      why: Long,
      price: Schema.optional(Short),
      url: Schema.optional(GenUiUrl),
      imageUrl: Schema.optional(GenUiUrl),
    }),
    runnerUp: Schema.optional(
      Schema.Struct({ title: Short, why: Schema.optional(Long), url: Schema.optional(GenUiUrl) }),
    ),
    confirm: GenUiAction,
  }),
  el("Timeline", {
    steps: ids(
      Schema.Struct({
        title: Short,
        status: Schema.Literals(["done", "active", "todo", "failed"]),
        at: Schema.optional(Short),
        detail: Schema.optional(Short),
      }),
      20,
    ),
  }),
  el("LinkCard", {
    title: Short,
    url: GenUiUrl,
    subtitle: Schema.optional(Short),
    kind: Schema.optional(Schema.Literals(["map", "link", "pr", "doc"])),
  }),
  el("ImageTiles", { images: ids(Image, 12) }),
  el("Gallery", { images: ids(Image, 24), layout: opt(Schema.Literals(["grid", "strip"])) }),
  // Containers: Grid lays children out in `cols` equal columns; Tabs and
  // Accordion pair children[i] with tabs[i] / items[i].
  el("Grid", { cols: opt(Int(1, 6)) }),
  el("Tabs", { tabs: ids(Short, 8) }),
  el("Accordion", {
    items: ids(Schema.Struct({ title: Short, hint: opt(Short), open: opt(Schema.Boolean) }), 12),
  }),
  el("Progress", {
    label: Short,
    value: Num,
    max: opt(Num),
    hint: opt(Short),
    lane: opt(GenUiLane),
  }),
  el("Gauge", {
    label: Short,
    value: Num,
    max: opt(Num),
    unit: opt(Str(12)),
    hint: opt(Short),
    lane: opt(GenUiLane),
  }),
  el("Chart", {
    kind: Schema.Literals(["bar", "line", "area", "donut"]),
    title: opt(Short),
    labels: ids(Short, 40),
    series: ids(Schema.Struct({ name: Short, values: ids(Num, 40), lane: opt(GenUiLane) }), 4),
    unit: opt(Str(12)),
  }),
  el("Kanban", {
    lanes: ids(Schema.Struct({ title: Short, lane: opt(GenUiLane), items: GenUiRows }), 6),
  }),
  el("Map", {
    title: Short,
    lat: Num.check(Schema.isBetween({ minimum: -85, maximum: 85 })),
    lng: Num.check(Schema.isBetween({ minimum: -180, maximum: 180 })),
    zoom: opt(Int(3, 18)),
    subtitle: opt(Short),
    url: opt(GenUiUrl),
  }),
  el("Form", {
    /** The thread the filled form is sent to, as one user message. */
    threadId: Short,
    title: opt(Short),
    intro: opt(Long),
    submitLabel: opt(Short),
    fields: ids(
      Schema.Struct({
        name: Short,
        label: Short,
        kind: Schema.Literals(["text", "textarea", "number", "date", "select", "toggle"]),
        options: opt(ids(Short, 12)),
        placeholder: opt(Short),
        default: opt(Schema.Union([Short, Num, Schema.Boolean])),
        required: opt(Schema.Boolean),
      }),
      10,
    ),
    /** The message, with {name} replaced by each answer; default is "label: answer" lines. */
    template: opt(Long),
  }),
  el("Callout", {
    title: Short,
    body: opt(Long),
    lane: opt(GenUiLane),
    actions: opt(ids(GenUiAction, 3)),
  }),
  el("Person", {
    name: Short,
    role: opt(Short),
    avatarUrl: opt(GenUiUrl),
    detail: opt(Long),
    status: opt(Short),
    lane: opt(GenUiLane),
    actions: opt(ids(GenUiAction, 3)),
  }),
  el("Code", {
    code: Str(8000),
    language: opt(Str(24)),
    title: opt(Short),
    /** Color +/- lines as a diff. */
    diff: opt(Schema.Boolean),
  }),
  // A one-off visual beyond the catalog: HTML+CSS(+JS) in a sandboxed iframe
  // with no app access and no network. Theme colors arrive as CSS variables.
  el("Html", { html: Str(30000), height: opt(Int(60, 1200)), title: opt(Short) }),
  // Live data: the open signals of these threads (or every thread), read from
  // the environment's signal feed at render time rather than copied into the spec.
  el("Signals", {
    lane: Schema.optional(Schema.Literals(["green", "yellow", "red"])),
    threadIds: Schema.optional(ids(Short, 30)),
  }),
]);
export type GenUiElement = typeof GenUiElement.Type;
export type GenUiElementType = GenUiElement["type"];

export const MAX_GEN_UI_ELEMENTS = 80;

export const GenUiSpec = Schema.Struct({
  root: Short,
  elements: Schema.Record(Short, GenUiElement),
});
export type GenUiSpec = typeof GenUiSpec.Type;

const decodeSpec = Schema.decodeUnknownResult(GenUiSpec);

/** Element types that may hold children; the rest are leaves. */
const CONTAINERS = new Set<GenUiElementType>(["Stack", "Card", "Grid", "Tabs", "Accordion"]);

/**
 * Decode and check a spec: every child id exists, only containers have
 * children, no element is reached twice (so no cycles), and the tree stays
 * small. Returns the spec or a one-line reason.
 */
export function parseGenUiSpec(
  input: unknown,
): { readonly spec: GenUiSpec } | { readonly error: string } {
  const decoded = decodeSpec(input);
  if (decoded._tag === "Failure") return { error: String(decoded.failure).slice(0, 500) };
  const spec = decoded.success;
  const count = Object.keys(spec.elements).length;
  if (count > MAX_GEN_UI_ELEMENTS) return { error: `more than ${MAX_GEN_UI_ELEMENTS} elements` };
  const seen = new Set<string>();
  const visit = (id: string, depth: number): string | null => {
    const element = spec.elements[id];
    if (element === undefined) return `unknown element "${id}"`;
    if (seen.has(id)) return `element "${id}" is used twice`;
    if (depth > 8) return "nested deeper than 8";
    seen.add(id);
    const children = element.children ?? [];
    if (children.length > 0 && !CONTAINERS.has(element.type)) {
      return `${element.type} cannot have children`;
    }
    for (const child of children) {
      const error = visit(child, depth + 1);
      if (error !== null) return error;
    }
    return null;
  };
  const error = visit(spec.root, 0);
  return error === null ? { spec } : { error };
}

/** Fence language agents use to put a spec in a chat message. */
export const GEN_UI_FENCE_LANGUAGE = "p3-ui";
