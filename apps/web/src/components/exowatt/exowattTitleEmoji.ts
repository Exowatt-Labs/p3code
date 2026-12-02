/**
 * Exowatt: a title that starts with an emoji ("📥 Intake") already names its icon, so the
 * emoji takes the icon slot and the rest is the title shown beside it. Stored titles never change.
 */

// One emoji: a flag, a keycap, or a pictograph (emoji-styled, or text-styled with VS16 or a
// skin tone, so "© 2026" stays text) with its modifiers, tags and ZWJ-joined parts.
const PART =
  "(?:\\p{Emoji_Presentation}|\\p{Extended_Pictographic}(?=\\uFE0F|\\p{Emoji_Modifier}))[\\uFE0F\\p{Emoji_Modifier}\\u{E0020}-\\u{E007F}]*";
const LEADING_EMOJI = new RegExp(
  `^(\\p{Regional_Indicator}{2}|[#*0-9]\\uFE0F?\\u20E3|${PART}(?:\\u200D\\p{Extended_Pictographic}[\\uFE0F\\p{Emoji_Modifier}]*)*)\\s*`,
  "u",
);

/** The title's leading emoji and the title after it; `emoji` is null when there is none to lift. */
export function splitLeadingEmoji(title: string): { emoji: string | null; rest: string } {
  const match = LEADING_EMOJI.exec(title.trimStart());
  const rest = match ? title.trimStart().slice(match[0].length) : "";
  // An emoji-only title keeps its text so the row is never blank.
  return match && rest.length > 0 ? { emoji: match[1]!, rest } : { emoji: null, rest: title };
}
