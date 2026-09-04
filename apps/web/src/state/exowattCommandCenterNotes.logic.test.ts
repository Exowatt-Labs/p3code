import { EventId, type OrchestrationThreadActivity } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { deriveExowattCommandCenterNotes } from "./exowattCommandCenterNotes.logic";

const NOW = Date.parse("2026-09-03T18:00:00.000Z");
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

function activity(
  kind: string,
  summary: string,
  payload: unknown,
  createdAt: string,
  tone: OrchestrationThreadActivity["tone"] = "info",
): OrchestrationThreadActivity {
  return {
    id: EventId.make(`${kind}:${createdAt}`),
    tone,
    kind,
    summary,
    payload,
    turnId: null,
    createdAt,
  };
}

const target = { targetThreadId: "readme", targetTitle: "Update README" };

describe("deriveExowattCommandCenterNotes", () => {
  it("lists the relay's work and the supervisor's interventions in time order, tones intact", () => {
    const notes = deriveExowattCommandCenterNotes([
      activity("supervision.hold", "Gave up on Update README", {}, iso(-10_000), "error"),
      activity("command-center.dispatched", 'Dispatched "Update README"', target, iso(-60_000)),
      activity("tool.completed", "mcp_p3_thread_create", {}, iso(-59_000)),
      activity("supervision.resume", "Nudged Update README", {}, iso(-30_000)),
      activity(
        "command-center.forwarded",
        'Forwarded to "Update README"',
        { ...target, messageId: "m1" },
        iso(-20_000),
      ),
    ]);
    expect(notes.map((note) => [note.kind, note.text, note.tone])).toEqual([
      ["work", 'Dispatched "Update README"', "info"],
      ["supervision", "Nudged Update README", "info"],
      ["work", 'Forwarded to "Update README"', "info"],
      ["supervision", "Gave up on Update README", "error"],
    ]);
  });

  it("shows one listener per target: re-attaches after a timeout are folded away", () => {
    const listen = (
      kind: string,
      summary: string,
      listenId: string,
      at: number,
      outcome?: string,
    ) => activity(kind, summary, { ...target, listenId, ...(outcome ? { outcome } : {}) }, iso(at));
    const notes = deriveExowattCommandCenterNotes([
      listen("command-center.listen.started", 'Listening to "Update README"', "l1", -90_000),
      listen(
        "command-center.listen.ended",
        'Still listening to "Update README"',
        "l1",
        -80_000,
        "timeout",
      ),
      listen("command-center.listen.started", 'Listening to "Update README"', "l2", -70_000),
      listen(
        "command-center.listen.ended",
        '"Update README" reached finished',
        "l2",
        -60_000,
        "finished",
      ),
      listen("command-center.listen.started", 'Listening to "Update README"', "l3", -50_000),
      listen(
        "command-center.listen.ended",
        'Stopped listening to "Update README"',
        "l3",
        -40_000,
        "interrupted",
      ),
    ]);
    expect(notes.map((note) => note.text)).toEqual([
      'Listening to "Update README"',
      '"Update README" reached finished',
      'Listening to "Update README"',
      'Stopped listening to "Update README"',
    ]);
  });

  it("is empty for a thread with no relay or supervisor activity", () => {
    expect(
      deriveExowattCommandCenterNotes([activity("task.completed", "done", {}, iso(0))]),
    ).toEqual([]);
  });
});
