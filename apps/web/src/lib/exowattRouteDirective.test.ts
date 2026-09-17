import { ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { extractTrailingRouteDirective, formatRouteCaption } from "./exowattRouteDirective";

const readmeId = ThreadId.make("thread-readme");
const colourId = ThreadId.make("thread-colour");

// The block exactly as the Command Center's Route-to control used to append
// it (and as the relay prompt still reads it).
const forwardBlock = [
  "<route_to>",
  "Forward the message above, verbatim, to each thread listed here, then wait on each until it reaches a milestone.",
  '- "Update README" (thread thread-readme)',
  `- "Pick a 'colour'" (thread thread-colour)`,
  "</route_to>",
].join("\n");
const newThreadBlock = [
  "<route_to>",
  "Start a new thread with the message above as its first turn, then wait on it until it reaches a milestone.",
  "- new thread",
  "</route_to>",
].join("\n");

describe("exowattRouteDirective", () => {
  it("strips a trailing route block and reads its targets", () => {
    expect(extractTrailingRouteDirective(`Add dark mode\n\n${forwardBlock}`)).toEqual({
      promptText: "Add dark mode",
      targets: [
        { threadId: readmeId, title: "Update README" },
        { threadId: colourId, title: "Pick a 'colour'" },
      ],
    });
  });

  it("reads a new-thread route", () => {
    const extracted = extractTrailingRouteDirective(`Add dark mode\n\n${newThreadBlock}`);
    expect(extracted).toEqual({
      promptText: "Add dark mode",
      targets: [{ threadId: null, title: "a new thread" }],
    });
    expect(formatRouteCaption(extracted.targets)).toBe("→ a new thread");
  });

  it("leaves text alone when there is no route", () => {
    expect(extractTrailingRouteDirective("Hello")).toEqual({ promptText: "Hello", targets: [] });
    // A block the user typed mid-message is not a route.
    const inline = "<route_to>\n- new thread\n</route_to>\n\nand more words";
    expect(extractTrailingRouteDirective(inline).targets).toEqual([]);
  });

  it("is stripped from the user's bubble and surfaced as targets", () => {
    // Mirrors the user-message row: the bubble shows promptText, the
    // caption formats the targets.
    const displayed = extractTrailingRouteDirective(
      `Ship it\n\n<route_to>\n- "Update README" (thread thread-readme)\n</route_to>`,
    );
    expect(displayed.promptText).toBe("Ship it");
    expect(displayed.targets).toEqual([{ threadId: readmeId, title: "Update README" }]);
    expect(formatRouteCaption(displayed.targets)).toBe("→ Update README");
  });
});
