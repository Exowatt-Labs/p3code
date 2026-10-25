// One emoji (with its modifiers and ZWJ parts) as a single match.
const EMOJI =
  /\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic}\uFE0F?)*/gu;

/**
 * At most one emoji per row: keeps the first emoji in `text` and drops the
 * rest (so two never sit side by side), then tidies the spaces left behind.
 * `allowEmoji: false` drops them all, for a row whose lane dot already marks it.
 */
export function tidyEmoji(text: string, allowEmoji = true): string {
  let kept = !allowEmoji;
  const out = text.replace(EMOJI, (emoji) => {
    if (kept) return "";
    kept = true;
    return emoji;
  });
  return out.replace(/\s{2,}/g, " ").trim();
}

const LEADING_EMOJI = new RegExp(`^\\s*(${EMOJI.source})\\s*`, "u");

/** Splits a title's leading emoji (its icon) from the words after it. */
export function splitLeadingEmoji(text: string): { emoji: string | null; rest: string } {
  const match = LEADING_EMOJI.exec(text);
  if (!match) return { emoji: null, rest: tidyEmoji(text, false) };
  return { emoji: match[1] ?? null, rest: tidyEmoji(text.slice(match[0].length), false) };
}

export type SectionTone = "green" | "yellow" | "red" | "info" | "neutral";

const TONE_BY_EMOJI: Record<string, SectionTone> = {
  "🟢": "green",
  "✅": "green",
  "🟡": "yellow",
  "⚠️": "yellow",
  "🔴": "red",
  "❌": "red",
  "🏃": "info",
  "🔵": "info",
};

/**
 * A section's tone from its title: a lane emoji up front ("🟡 Say yes"), else
 * a few plain words ("Working", "Done"). The label comes back without emoji.
 */
export function sectionTone(title: string): { tone: SectionTone; label: string } {
  const { emoji, rest } = splitLeadingEmoji(title);
  const fromEmoji = emoji ? TONE_BY_EMOJI[emoji] : undefined;
  if (fromEmoji) return { tone: fromEmoji, label: rest };
  const word = rest.toLowerCase();
  const tone: SectionTone = /\b(working|running|in progress)\b/.test(word)
    ? "info"
    : /\b(done|shipped|finished)\b/.test(word)
      ? "green"
      : /\b(error|failed|blocked)\b/.test(word)
        ? "red"
        : /\b(needs you|you|say yes|waiting|approve)\b/.test(word)
          ? "yellow"
          : "neutral";
  return { tone, label: emoji && !fromEmoji ? `${emoji} ${rest}` : rest };
}

/** At most `max` characters, cut at a word with an ellipsis. */
export function clip(text: string, max: number): string {
  const flat = text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // markdown links keep their words
    .replace(/[*_`#>]+/g, "")
    .replace(/(^|\n)\s*(?:[-•]|\d+\.)\s+/g, "$1") // list markers
    .replace(/\s+/g, " ")
    .trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${space > max * 0.6 ? cut.slice(0, space) : cut}…`;
}
