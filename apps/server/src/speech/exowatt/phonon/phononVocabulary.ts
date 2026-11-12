// Exowatt: Phonon-2's prebuilt TDT decoder has no biasing hook, so the dictionary corrects its
// text. It writes digits as spoken ("P three code"), too far from "P3 Code" for upstream's fuzzy
// pass, so each term also gets its spoken spellings as exact aliases, which keep its casing.
import type { SpeechCustomWords } from "@t3tools/contracts";

const ONES = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const MAX_SPELLINGS_PER_TOKEN = 6;
const MAX_ALIASES_PER_TERM = 24;

/** How a digit run is said: "3" -> three, "42" -> forty two / four two. Longer runs digit by digit. */
function spokenNumbers(digits: string): string[] {
  const byDigit = [...digits].map((digit) => ONES[Number(digit)]!).join(" ");
  const value = Number(digits);
  if (digits.length > 2 || (digits.length === 2 && digits.startsWith("0"))) return [byDigit];
  if (value < 20) return [ONES[value]!];
  const tens = TENS[Math.floor(value / 10)]!;
  const ones = value % 10;
  const cardinal = ones === 0 ? tens : `${tens} ${ONES[ones]}`;
  return [...new Set([cardinal, `${tens}-${ONES[ones]}`, byDigit])].filter(
    (spelling) => !spelling.endsWith("-zero"),
  );
}

/** Letter runs that are words by themselves, so "a one" must stay ordinary speech for a term like "A1". */
const WORD_LETTERS = new Set(["a", "i"]);

/** Spoken spellings of one term token, e.g. "P3" -> "P 3", "P three", "P-3". */
function tokenSpellings(token: string): string[] {
  // Letter and digit runs; the punctuation between them ("GPT-4", "Phonon-2") is not spoken.
  const parts = token.match(/\p{N}+|[\p{L}\p{M}]+/gu) ?? [];
  if (!/\p{N}/u.test(token) || parts.length === 0) return [token];
  // Numbers said as words only when no letter run is a word of its own.
  const sayNumbers = !parts.some((part) => WORD_LETTERS.has(part.toLocaleLowerCase()));
  let spellings = [""];
  for (const part of parts) {
    const options = /^\p{N}+$/u.test(part)
      ? [part, ...(sayNumbers ? spokenNumbers(part) : [])]
      : [part];
    spellings = spellings.flatMap((prefix) =>
      options.map((option) => (prefix ? `${prefix} ${option}` : option)),
    );
  }
  const joined = parts.length > 1 ? [parts.join("-")] : [];
  return [...new Set([token, ...spellings, ...joined])].slice(0, MAX_SPELLINGS_PER_TOKEN);
}

/** Every spoken spelling of `term` other than the term itself. */
export function phononSpokenAliases(term: string): string[] {
  // A bare number ("42") would rewrite every spoken number; only terms with letters get aliases.
  if (!/\p{L}/u.test(term) || !/\p{N}/u.test(term)) return [];
  const tokens = term.split(/\s+/).filter(Boolean);
  let spellings = [""];
  for (const token of tokens) {
    const options = tokenSpellings(token);
    spellings = spellings
      .flatMap((prefix) => options.map((option) => (prefix ? `${prefix} ${option}` : option)))
      .slice(0, MAX_ALIASES_PER_TERM + 1);
  }
  const own = term.toLocaleLowerCase();
  return [...new Set(spellings)]
    .filter((spelling) => spelling.toLocaleLowerCase() !== own)
    .slice(0, MAX_ALIASES_PER_TERM);
}

const phononModels = new WeakSet<object>();

/** Marks a loaded model as Phonon-2, so SpeechService extends its dictionary for it. */
export function markPhononSpeechModel<Model extends object>(model: Model): Model {
  phononModels.add(model);
  return model;
}

/**
 * The dictionary SpeechService corrects a model's text with. For Phonon-2 each term also gets
 * its spoken spellings as aliases, after the user's own, so one exact pass (user and spoken
 * aliases, longest first) runs before upstream's fuzzy match, as for every other engine.
 */
export function exowattSpeechDictionary(
  model: object,
  dictionary: SpeechCustomWords,
): SpeechCustomWords {
  if (!phononModels.has(model)) return dictionary;
  const taken = new Set(
    dictionary
      .flatMap(({ term, aliases }) => [term, ...aliases])
      .map((word) => word.toLocaleLowerCase()),
  );
  return dictionary.map(({ term, aliases }) => ({
    term,
    aliases: [
      ...aliases,
      ...phononSpokenAliases(term).filter((alias) => !taken.has(alias.toLocaleLowerCase())),
    ],
  }));
}
