import { describe, expect, it } from "vite-plus/test";

import {
  phiWorkspaceStateFromEntryAppended,
  phiWorkspaceStateQuestion,
} from "./PhiWorkspaceState.ts";

describe("Phi workspace-state record", () => {
  it("reads the contract fields from an entry_appended record", () => {
    const record = phiWorkspaceStateFromEntryAppended({
      type: "entry_appended",
      entry: {
        type: "custom",
        customType: "workspace-state",
        id: "e1",
        data: {
          v: 1,
          session_id: "s",
          session_file: "/tmp/s.jsonl",
          cwd: "/tmp",
          host: "h",
          end_state: "awaiting-human",
          question: "  Promote to LKG, or hold?  ",
          open_items: ["docs"],
          feads: { epic: "forca-xxx", open_children: 1 },
          source: "tool",
          ts: 1788314333146,
        },
      },
    });
    expect(record).toEqual({
      endState: "awaiting-human",
      question: "Promote to LKG, or hold?",
      openItems: ["docs"],
      feadsEpic: "forca-xxx",
      source: "tool",
      ts: 1788314333146,
    });
    expect(phiWorkspaceStateQuestion(record!)).toBe("Promote to LKG, or hold?");
  });

  it("ignores other custom entries and unknown end states", () => {
    expect(
      phiWorkspaceStateFromEntryAppended({
        type: "entry_appended",
        entry: { type: "custom", customType: "plannotator", data: { end_state: "awaiting-human" } },
      }),
    ).toBeUndefined();
    expect(
      phiWorkspaceStateFromEntryAppended({
        type: "entry_appended",
        entry: { type: "custom", customType: "workspace-state", data: { end_state: "paused" } },
      }),
    ).toBeUndefined();
    expect(
      phiWorkspaceStateFromEntryAppended({ type: "entry_appended", entry: { type: "label" } }),
    ).toBeUndefined();
    expect(phiWorkspaceStateFromEntryAppended({ type: "entry_appended" })).toBeUndefined();
  });

  it("falls back to a generic prompt when awaiting-human carries no question", () => {
    const record = phiWorkspaceStateFromEntryAppended({
      type: "entry_appended",
      entry: {
        type: "custom",
        customType: "workspace-state",
        data: { end_state: "awaiting-human", question: "   ", source: "classifier" },
      },
    });
    expect(record?.question).toBeUndefined();
    expect(phiWorkspaceStateQuestion(record!)).toBe("Phi is waiting on your decision.");
  });
});
