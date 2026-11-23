import { describe, expect, it } from "vite-plus/test";

import {
  buildPromptSuggestionsPrompt,
  sanitizePromptSuggestions,
} from "./exowattPromptSuggestions.ts";

describe("sanitizePromptSuggestions", () => {
  it("strips numbering, bullets and quotes, collapses whitespace and drops non-strings", () => {
    expect(
      sanitizePromptSuggestions([
        "1. Open the PR",
        '- "Run the tests"',
        "  Show me\nthe diff  ",
        42,
        "",
        "   ",
      ]),
    ).toEqual(["Open the PR", "Run the tests", "Show me the diff"]);
  });

  it("drops case and punctuation duplicates, overlong lines, and keeps at most four", () => {
    expect(
      sanitizePromptSuggestions([
        "Open the PR",
        "open the pr.",
        "x".repeat(121),
        "Run the tests",
        "Show the diff",
        "Ship it",
        "Undo that",
      ]),
    ).toEqual(["Open the PR", "Run the tests", "Show the diff", "Ship it"]);
  });
});

describe("buildPromptSuggestionsPrompt", () => {
  it("keeps the start of the request and the end of a long reply", () => {
    const { prompt } = buildPromptSuggestionsPrompt({
      projectTitle: "p3code",
      userMessage: "Fix the sidebar",
      assistantMessage: `${"a".repeat(5_000)}Want me to open a PR?`,
    });
    expect(prompt).toContain('in the project "p3code"');
    expect(prompt).toContain("Fix the sidebar");
    expect(prompt).toContain("Want me to open a PR?");
    expect(prompt).not.toContain("a".repeat(3_001));
  });
});
