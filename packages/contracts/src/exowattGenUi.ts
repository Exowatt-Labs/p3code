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

export const GenUiLane = Schema.Literals(["green", "yellow", "red", "neutral"]);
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

export const GenUiElement = Schema.Union([
  el("Stack", {
    direction: Schema.optional(Schema.Literals(["row", "column"])),
  }),
  el("Card", { title: Schema.optional(Short), description: Schema.optional(Long) }),
  el("Heading", { text: Short }),
  el("Text", { content: Long, muted: Schema.optional(Schema.Boolean) }),
  el("Badge", { label: Short, lane: Schema.optional(GenUiLane) }),
  el("Metric", { label: Short, value: Short, hint: Schema.optional(Short) }),
  el("Table", {
    columns: ids(Schema.Struct({ key: Short, label: Short }), 8),
    rows: ids(Schema.Record(Schema.String, Schema.Union([Short, Schema.Number])), 50),
  }),
  el("Schedule", {
    title: Schema.optional(Short),
    startHour: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 23 }))),
    endHour: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 24 }))),
    days: ids(
      Schema.Struct({
        label: Short,
        blocks: ids(
          Schema.Struct({
            start: HHMM,
            end: HHMM,
            title: Short,
            detail: Schema.optional(Short),
            lane: Schema.optional(GenUiLane),
            threadId: Schema.optional(Short),
            url: Schema.optional(GenUiUrl),
          }),
          20,
        ),
      }),
      7,
    ),
  }),
  el("ActionList", {
    items: ids(
      Schema.Struct({
        title: Short,
        detail: Schema.optional(Long),
        /** What the thread decided or did last; filled from `threadId` when omitted. */
        snippet: Schema.optional(Long),
        lane: Schema.optional(GenUiLane),
        threadId: Schema.optional(Short),
        actions: Schema.optional(ids(GenUiAction, 3)),
      }),
      20,
    ),
  }),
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
  el("ImageTiles", {
    images: ids(
      Schema.Struct({
        url: GenUiUrl,
        caption: Schema.optional(Short),
        href: Schema.optional(GenUiUrl),
      }),
      12,
    ),
  }),
  // Live data: the open signals of these threads (or every thread), read from
  // the environment's signal feed at render time rather than copied into the spec.
  el("Signals", {
    lane: Schema.optional(Schema.Literals(["green", "yellow", "red"])),
    threadIds: Schema.optional(ids(Short, 30)),
  }),
]);
export type GenUiElement = typeof GenUiElement.Type;
export type GenUiElementType = GenUiElement["type"];

export const MAX_GEN_UI_ELEMENTS = 60;

export const GenUiSpec = Schema.Struct({
  root: Short,
  elements: Schema.Record(Short, GenUiElement),
});
export type GenUiSpec = typeof GenUiSpec.Type;

const decodeSpec = Schema.decodeUnknownResult(GenUiSpec);

/** Element types that may hold children; the rest are leaves. */
const CONTAINERS = new Set<GenUiElementType>(["Stack", "Card"]);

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
