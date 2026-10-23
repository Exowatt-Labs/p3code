import { describe, expect, it } from "vite-plus/test";

import { parseGenUiSpec } from "./exowattGenUi.ts";

const weekend = {
  root: "root",
  elements: {
    root: { type: "Card", props: { title: "Weekend" }, children: ["cal", "pick"] },
    cal: {
      type: "Schedule",
      props: {
        days: [
          {
            label: "Sat",
            blocks: [
              { start: "10:00", end: "11:00", title: "Groomer", lane: "yellow", threadId: "t1" },
            ],
          },
        ],
      },
    },
    pick: {
      type: "Choice",
      props: {
        question: "Brunch?",
        pick: { title: "Palma", why: "Closest" },
        confirm: { label: "Book it", action: "send_message", threadId: "t1", text: "Book Palma" },
      },
    },
  },
};

describe("parseGenUiSpec", () => {
  it("accepts a catalog spec", () => {
    expect("spec" in parseGenUiSpec(weekend)).toBe(true);
  });

  it("rejects unknown types, script URLs, bad times and broken trees", () => {
    const bad = (patch: Record<string, unknown>) =>
      parseGenUiSpec({ ...weekend, elements: { ...weekend.elements, ...patch } });
    expect("error" in bad({ cal: { type: "Script", props: { code: "alert(1)" } } })).toBe(true);
    expect(
      "error" in
        bad({ cal: { type: "LinkCard", props: { title: "x", url: "javascript:alert(1)" } } }),
    ).toBe(true);
    expect(
      "error" in
        bad({
          cal: {
            type: "Schedule",
            props: { days: [{ label: "Sat", blocks: [{ start: "25:00", end: "1", title: "x" }] }] },
          },
        }),
    ).toBe(true);
    expect(parseGenUiSpec({ ...weekend, root: "missing" })).toEqual({
      error: 'unknown element "missing"',
    });
    expect("error" in bad({ pick: { type: "Card", props: {}, children: ["root"] } })).toBe(true);
    expect(
      "error" in bad({ cal: { type: "Text", props: { content: "x" }, children: ["pick"] } }),
    ).toBe(true);
  });
});
