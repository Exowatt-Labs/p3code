/**
 * exowatt: the prompt, output schema and cleanup for the 3–4 next-prompt chips
 * shown under a finished turn. One small call per turn; the reply is untrusted
 * model text, so `sanitizePromptSuggestions` decides what reaches the chips.
 */
import * as Schema from "effect/Schema";

import { limitSection } from "./textGenerationUtils.ts";

const MAX_PROMPT_SUGGESTIONS = 4;
const MAX_SUGGESTION_CHARS = 120;

export interface PromptSuggestionsPromptInput {
  readonly projectTitle?: string | undefined;
  readonly userMessage: string;
  readonly assistantMessage: string;
}

export function buildPromptSuggestionsPrompt(input: PromptSuggestionsPromptInput) {
  const project = input.projectTitle?.trim();
  const prompt = [
    `Suggest what the user will most likely send next to their AI agent${project ? ` in the project "${limitSection(project, 80)}"` : ""}.`,
    "Write 3 or 4 different messages, each as the user would type it, under 12 words, specific to this conversation.",
    "Cover the obvious next step, a way to check the result, and one useful alternative. If the agent asked the user a question, answer it in at least one.",
    "No numbering, quotes, greetings or questions about the agent itself.",
    'Reply with only JSON: {"suggestions": ["...", "..."]}',
    "",
    "<user_message>",
    limitSection(input.userMessage.trim(), 1_500),
    "</user_message>",
    "<agent_reply>",
    // The end of a long reply holds its conclusion and any question back to the user.
    tail(input.assistantMessage.trim(), 3_000),
    "</agent_reply>",
  ].join("\n");
  const outputSchema = Schema.Struct({ suggestions: Schema.Array(Schema.String) });
  return { prompt, outputSchema };
}

function tail(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  const first = value.charCodeAt(value.length - maxChars);
  // Never start on the low half of a surrogate pair.
  const start = value.length - maxChars + (first >= 0xdc00 && first <= 0xdfff ? 1 : 0);
  return `[truncated]\n\n${value.slice(start)}`;
}

/** Single-line, unquoted, de-numbered, deduplicated suggestions; at most four. */
export function sanitizePromptSuggestions(raw: ReadonlyArray<unknown>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const text = entry
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^(?:[-*•]|\d+[.)])\s+/, "")
      .replace(/^["'“‘`]+|["'”’`]+$/g, "")
      .trim();
    if (text.length === 0 || text.length > MAX_SUGGESTION_CHARS) continue;
    const key = text.toLowerCase().replace(/[.!?]+$/, "");
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(text);
    if (result.length === MAX_PROMPT_SUGGESTIONS) break;
  }
  return result;
}
