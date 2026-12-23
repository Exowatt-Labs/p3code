import type { ProviderDriverKind } from "@t3tools/contracts";

/** exowatt: the company behind a model, for drawing its logo. */
export type ModelVendor =
  | "anthropic"
  | "openai"
  | "google"
  | "deepseek"
  | "moonshot"
  | "qwen"
  | "zai";

/** A family name at the start of a word, not run into more letters: `claude-sonnet`, "GPT-5". */
const family = (names: string) => new RegExp(`\\b(?:${names})(?![a-z])`, "i");

const VENDOR_PATTERNS: ReadonlyArray<readonly [ModelVendor, RegExp]> = [
  ["anthropic", family("claude")],
  // A compact version stays part of the name (`gpt4o`), so `gpt4all` is not GPT.
  ["openai", /\b(?:chat)?gpt(?:\d+(?:\.\d+)?o?)?(?![a-z0-9])/i],
  // OpenAI's o-series, such as `o3` and `o4-mini`.
  ["openai", /\bo[1-9](?![a-z0-9])/i],
  ["google", family("gemini")],
  ["deepseek", family("deepseek")],
  ["moonshot", family("kimi|moonshot")],
  ["qwen", family("qwen")],
  ["zai", family("(?:chat)?glm")],
];

const MODEL_VENDORS = new Set<string>(VENDOR_PATTERNS.map(([vendor]) => vendor));

export const isModelVendor = (value: string | null | undefined): value is ModelVendor =>
  value != null && MODEL_VENDORS.has(value);

/** The vendor whose family name comes first in `text`, or null when it names none. */
function firstVendorIn(text: string): ModelVendor | null {
  let first: { vendor: ModelVendor; index: number } | null = null;
  for (const [vendor, pattern] of VENDOR_PATTERNS) {
    const index = text.search(pattern);
    if (index >= 0 && (first === null || index < first.index)) first = { vendor, index };
  }
  return first?.vendor ?? null;
}

/**
 * The vendor of a model, by the family name in its id (the slug without its provider prefix),
 * else in its name, such as "Claude" in "Fast — Claude Haiku 4.5". Null when neither names one.
 */
export function modelVendor(model: {
  readonly slug: string;
  readonly name?: string | undefined;
}): ModelVendor | null {
  const id = model.slug.slice(model.slug.lastIndexOf("/") + 1);
  return firstVendorIn(id) ?? firstVendorIn(model.name ?? "");
}

/** Providers that serve models from many vendors under one logo. */
const MULTI_VENDOR_DRIVER_KINDS: ReadonlySet<string> = new Set(["phi", "pi"]);

/**
 * The vendor logo a model picker row draws in place of its provider's, or null to keep the
 * provider's. Single-vendor providers (Claude, Codex) keep theirs: it already is the vendor's.
 */
export function modelPickerRowVendor(
  driverKind: ProviderDriverKind,
  model: { readonly slug: string; readonly name?: string | undefined },
): ModelVendor | null {
  return MULTI_VENDOR_DRIVER_KINDS.has(driverKind) ? modelVendor(model) : null;
}
