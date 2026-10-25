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

  it("accepts row snippets and the thread controls", () => {
    const list = {
      root: "l",
      elements: {
        l: {
          type: "ActionList",
          props: {
            items: [
              {
                title: "📱 Verizon",
                snippet: "Retries at 3:20pm",
                threadId: "t1",
                actions: ["quick_prompt", "push_thread", "snooze_thread"].map((action) => ({
                  label: action,
                  action,
                  threadId: "t1",
                })),
              },
            ],
          },
        },
      },
    };
    expect("spec" in parseGenUiSpec(list)).toBe(true);
    const unknown = structuredClone(list);
    unknown.elements.l.props.items[0]!.actions[0]!.action = "delete_thread";
    expect("spec" in parseGenUiSpec(unknown)).toBe(false);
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

  it("accepts the v2 catalog: containers, widgets and live bindings", () => {
    const dash = {
      root: "g",
      elements: {
        g: { type: "Grid", props: { cols: 3 }, children: ["kpis", "tabs", "acc"] },
        kpis: {
          type: "Kpis",
          props: {
            items: [
              { label: "Needs you", value: { $signals: { lane: "yellow" } } },
              { label: "Spend", value: 41.5, delta: "+3%", trend: "up", spark: [1, 2, 3] },
            ],
          },
        },
        tabs: { type: "Tabs", props: { tabs: ["Board", "Chart"] }, children: ["kan", "chart"] },
        kan: {
          type: "Kanban",
          props: {
            lanes: [
              { title: "Needs you", lane: "yellow", items: { $signals: { lane: "yellow" } } },
              { title: "Mine", items: [{ $thread: "t1" }, { title: "Plain" }] },
            ],
          },
        },
        chart: {
          type: "Chart",
          props: { kind: "bar", labels: ["Mon", "Tue"], series: [{ name: "PRs", values: [2, 5] }] },
        },
        acc: { type: "Accordion", props: { items: [{ title: "More" }] }, children: ["form"] },
        form: {
          type: "Form",
          props: {
            threadId: "t1",
            fields: [
              { name: "when", label: "When", kind: "select", options: ["Sat", "Sun"] },
              { name: "ok", label: "Book it", kind: "toggle" },
            ],
          },
        },
      },
    };
    expect(parseGenUiSpec(dash)).toEqual({ spec: dash });
    const leaves = [
      { type: "Progress", props: { label: "Build", value: 40 } },
      { type: "Gauge", props: { label: "CPU", value: 71, unit: "%" } },
      { type: "Map", props: { title: "Palma", lat: 25.77, lng: -80.19 } },
      { type: "Gallery", props: { images: [{ url: "https://x.test/a.png" }], layout: "strip" } },
      { type: "Callout", props: { title: "Heads up", lane: "info" } },
      { type: "Person", props: { name: "Jill Rose", role: "Mom" } },
      { type: "Code", props: { code: "+a\n-b", diff: true } },
      { type: "Html", props: { html: "<b>hi</b>", height: 120 } },
      { type: "Calendar", props: { days: [{ label: "Mon", blocks: [] }] } },
    ];
    for (const leaf of leaves) {
      expect(parseGenUiSpec({ root: "x", elements: { x: leaf } })).toEqual({
        spec: { root: "x", elements: { x: leaf } },
      });
    }
    const bad = (x: unknown) => "error" in parseGenUiSpec({ root: "x", elements: { x } });
    expect(bad({ type: "Map", props: { title: "x", lat: 95, lng: 0 } })).toBe(true);
    expect(bad({ type: "Gallery", props: { images: [{ url: "data:image/png;base64,x" }] } })).toBe(
      true,
    );
    expect(bad({ type: "Grid", props: { cols: 9 } })).toBe(true);
    expect(bad({ type: "Html", props: { html: "x".repeat(30001) } })).toBe(true);
  });
});
