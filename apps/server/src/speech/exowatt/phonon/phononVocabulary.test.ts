import { expect, it } from "vite-plus/test";

import { makeSpeechTextCorrector } from "../../customWords.ts";
import {
  exowattSpeechDictionary,
  markPhononSpeechModel,
  phononSpokenAliases,
} from "./phononVocabulary.ts";
import { joinPreviewText, phononPreviewCommitPoint } from "./phononPreview.ts";

it("spells terms with digits the way they are spoken", () => {
  expect(phononSpokenAliases("P3 Code")).toEqual(["P 3 Code", "P three Code", "P-3 Code"]);
  expect(phononSpokenAliases("Windows 11")).toEqual(["Windows eleven"]);
  expect(phononSpokenAliases("Phonon-2")).toContain("Phonon two");
  expect(phononSpokenAliases("GPT 42")).toEqual(
    expect.arrayContaining(["GPT forty two", "GPT four two"]),
  );
  // Plain words and bare numbers get none: a bare number would rewrite every spoken number.
  expect(phononSpokenAliases("Effect")).toEqual([]);
  expect(phononSpokenAliases("42")).toEqual([]);
  // "a one" and "I two" are ordinary speech, so A1 gets only its digit spellings.
  expect(phononSpokenAliases("A1")).toEqual(["A 1", "A-1"]);
});

it("corrects spoken spellings and near misses to the dictionary's casing", () => {
  const dictionary = [
    { term: "P3 Code", aliases: [] },
    { term: "Phonon-2", aliases: [] },
    { term: "Effect", aliases: [] },
    { term: "Bob", aliases: ["Robert"] },
    { term: "Roberts", aliases: [] },
  ];
  const phonon = markPhononSpeechModel({});
  const correct = makeSpeechTextCorrector(
    dictionary.map(({ term }) => term),
    exowattSpeechDictionary(phonon, dictionary),
  );
  expect(correct("I use P three code daily.")).toBe("I use P3 Code daily.");
  // Single capital letters no longer turn the whole term upper-case.
  expect(correct("open P 3 code")).toBe("open P3 Code");
  expect(correct("p3 code and P-3 code")).toBe("P3 Code and P3 Code");
  expect(correct("Phonon two is fast")).toBe("Phonon-2 is fast");
  // Upstream's fuzzy pass still runs against the terms.
  expect(correct("an efect system")).toBe("an Effect system");
  // A sentence break is not part of a term.
  expect(correct("I said P three. Code is next")).toBe("I said P three. Code is next");
  // The user's own aliases still win over the fuzzy pass.
  expect(correct("ask Robert")).toBe("ask Bob");
  // Other engines keep their dictionary as it is.
  expect(exowattSpeechDictionary({}, dictionary)).toBe(dictionary);
});

it("commits a long preview tail at its quietest frame, leaving recent audio", () => {
  const second = 16_000;
  const pcm = new Float32Array(30 * second).fill(0.5);
  expect(phononPreviewCommitPoint(pcm, 0, 20 * second)).toBeUndefined();
  pcm.fill(0, 12 * second, 12.1 * second);
  expect(phononPreviewCommitPoint(pcm, 0, 21 * second)).toBe(12 * second);
  // Silence too close to the end stays in the tail; even audio commits the 8 s minimum.
  const even = new Float32Array(30 * second).fill(0.5);
  even.fill(0, 28 * second, 28.1 * second);
  expect(phononPreviewCommitPoint(even, 0, 30 * second)).toBe(8 * second);
});

it("joins preview pieces with one space", () => {
  expect(joinPreviewText("", "b")).toBe("b");
  expect(joinPreviewText("a", "")).toBe("a");
  expect(joinPreviewText("a", "b")).toBe("a b");
});
