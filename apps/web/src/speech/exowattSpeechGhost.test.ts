import { expect, it } from "vite-plus/test";

import chatComposerSource from "../components/chat/ChatComposer.tsx?raw";
import speechInputSource from "./useEnvironmentSpeechInput.ts?raw";
import { resolveExowattSpeechGhost } from "./exowattSpeechGhost";

const at = (text: string, start: number, end = start) => ({ text, selection: { start, end } });
const ghosted = (ghost: ReturnType<typeof resolveExowattSpeechGhost>) =>
  ghost ? ghost.text.slice(ghost.start, ghost.end) : null;

it("merges the live transcript at the caret with the final commit's spacing", () => {
  const ghost = resolveExowattSpeechGhost(
    at("Please fix the bug", 10),
    { committed: "the login ", tentative: "page" },
    "en",
  );
  expect(ghost?.text).toBe("Please fix the login page the bug");
  expect(ghosted(ghost)).toBe("the login page");
});

it("replaces a selection and appends to an empty draft", () => {
  expect(
    resolveExowattSpeechGhost(
      at("keep THIS here", 5, 9),
      { committed: "", tentative: "that" },
      "en",
    )?.text,
  ).toBe("keep that here");
  const empty = resolveExowattSpeechGhost(at("", 0), { committed: "", tentative: "hello" }, "auto");
  expect(empty).toEqual({ text: "hello", start: 0, end: 5 });
});

it("shows nothing without a preview or a draft, or for an empty preview", () => {
  expect(resolveExowattSpeechGhost(at("x", 1), null, "en")).toBeNull();
  expect(resolveExowattSpeechGhost(null, { committed: "", tentative: "x" }, "en")).toBeNull();
  expect(resolveExowattSpeechGhost(at("x", 1), { committed: "", tentative: " " }, "en")).toBeNull();
});

// exowatt-speech-ghost-guard: an upstream merge dropped this once (e7f3612ddd). If it fails during
// a rebase, re-wire the ghost into the composer instead of deleting the test (exowatt-delta.md).
it("keeps the composer wired to the live dictation ghost", () => {
  expect(speechInputSource).toContain("previewTarget?.draft");
  expect(chatComposerSource).toContain("speechInput.exowattSpeechGhost");
  expect(chatComposerSource).toContain("speechGhost={speechGhost}");
});
