import { ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  appendRouteDirective,
  extractTrailingRouteDirective,
  formatRouteCaption,
  resolveRouteTargets,
  ROUTE_ALL,
  ROUTE_NEW,
} from "./exowattRouteDirective";
import { deriveDisplayedUserMessageState } from "./terminalContext";

const readme = { threadId: ThreadId.make("thread-readme"), title: "Update README" };
const colour = { threadId: ThreadId.make("thread-colour"), title: 'Pick a "colour"' };

describe("exowattRouteDirective", () => {
  it("resolves the selection against what is connected", () => {
    expect(resolveRouteTargets(ROUTE_ALL, [readme, colour])).toEqual([readme, colour]);
    expect(resolveRouteTargets(ROUTE_ALL, [])).toBe("new");
    expect(resolveRouteTargets(ROUTE_NEW, [readme])).toBe("new");
    expect(
      resolveRouteTargets({ kind: "thread", threadId: colour.threadId }, [readme, colour]),
    ).toEqual([colour]);
    // A remembered thread that has gone falls back to everything still connected.
    expect(resolveRouteTargets({ kind: "thread", threadId: colour.threadId }, [readme])).toEqual([
      readme,
    ]);
    expect(resolveRouteTargets({ kind: "thread", threadId: colour.threadId }, [])).toBe("new");
  });

  it("appends a route block the relay can read and the chat can strip", () => {
    const sent = appendRouteDirective("Add dark mode", [readme, colour]);
    expect(sent).toBe(
      [
        "Add dark mode",
        "",
        "<route_to>",
        "Forward the message above, verbatim, to each thread listed here, then wait on each until it reaches a milestone.",
        '- "Update README" (thread thread-readme)',
        `- "Pick a 'colour'" (thread thread-colour)`,
        "</route_to>",
      ].join("\n"),
    );
    expect(extractTrailingRouteDirective(sent)).toEqual({
      promptText: "Add dark mode",
      targets: [
        { threadId: readme.threadId, title: "Update README" },
        { threadId: colour.threadId, title: "Pick a 'colour'" },
      ],
    });
  });

  it("routes to a new thread", () => {
    const sent = appendRouteDirective("Add dark mode", "new");
    expect(sent).toContain("- new thread");
    expect(extractTrailingRouteDirective(sent)).toEqual({
      promptText: "Add dark mode",
      targets: [{ threadId: null, title: "a new thread" }],
    });
    expect(formatRouteCaption(extractTrailingRouteDirective(sent).targets)).toBe("→ a new thread");
  });

  it("leaves text alone when there is no route", () => {
    expect(appendRouteDirective("Hello", null)).toBe("Hello");
    expect(appendRouteDirective("Hello", [])).toBe("Hello");
    expect(extractTrailingRouteDirective("Hello")).toEqual({ promptText: "Hello", targets: [] });
    // A block the user typed mid-message is not a route.
    const inline = "<route_to>\n- new thread\n</route_to>\n\nand more words";
    expect(extractTrailingRouteDirective(inline).targets).toEqual([]);
  });

  it("is stripped from the user's bubble and surfaced as targets", () => {
    const displayed = deriveDisplayedUserMessageState(appendRouteDirective("Ship it", [readme]));
    expect(displayed.visibleText).toBe("Ship it");
    expect(displayed.routeTargets).toEqual([{ threadId: readme.threadId, title: "Update README" }]);
    expect(formatRouteCaption(displayed.routeTargets)).toBe("→ Update README");
  });
});
