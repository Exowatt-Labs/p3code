import { describe, expect, it } from "vite-plus/test";

import { promptSuggestionChips, starterPrompts } from "./exowattPromptChips";

describe("promptSuggestionChips", () => {
  it("uses the generated list, or the single suggestion an older server sends", () => {
    expect(promptSuggestionChips(null)).toEqual([]);
    expect(promptSuggestionChips({ text: "run the tests" })).toEqual(["run the tests"]);
    expect(promptSuggestionChips({ text: "run the tests", suggestions: [] })).toEqual([
      "run the tests",
    ]);
    expect(
      promptSuggestionChips({ text: "open the PR", suggestions: ["open the PR", "ship it"] }),
    ).toEqual(["open the PR", "ship it"]);
  });
});

describe("starterPrompts", () => {
  it("offers a project tour in a project and everyday Exowatt tasks in the scratch space", () => {
    const project = starterPrompts({ projectTitle: "p3code", scratch: false });
    expect(project[0]).toBe("Give me a quick tour of p3code");
    expect(project).toHaveLength(4);

    for (const input of [
      { projectTitle: "Chats", scratch: true },
      { projectTitle: null, scratch: false },
    ]) {
      const everyday = starterPrompts(input);
      expect(everyday).toContain("Ask a FluxBot what it can help me with");
      expect(everyday).toHaveLength(4);
    }
  });
});
