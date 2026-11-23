// exowatt: what the composer's prompt chips offer. After a turn: the run's suggestions (the
// provider's own first, then generated ones). In a new thread: a short static starter list.

/** The chips for an offered suggestion; older servers send only `text`. */
export function promptSuggestionChips(
  suggestion: {
    readonly text: string;
    readonly suggestions?: ReadonlyArray<string> | undefined;
  } | null,
): ReadonlyArray<string> {
  if (suggestion === null) return [];
  return suggestion.suggestions !== undefined && suggestion.suggestions.length > 0
    ? suggestion.suggestions
    : [suggestion.text];
}

/**
 * Starters for an empty thread, no model call. The scratch space (P3's "just chat" project,
 * where most non-engineers start) gets everyday Exowatt tasks; a real project gets a tour.
 */
export function starterPrompts(input: {
  readonly projectTitle: string | null;
  readonly scratch: boolean;
}): ReadonlyArray<string> {
  if (input.scratch || input.projectTitle === null) {
    return [
      "Ask a FluxBot what it can help me with",
      "Draft a short status update for my team",
      "Summarize a document I'll paste in",
      "Help me plan my week",
    ];
  }
  return [
    `Give me a quick tour of ${input.projectTitle}`,
    "What changed here recently?",
    "Run the tests and tell me what fails",
    "Find one small thing worth fixing",
  ];
}
