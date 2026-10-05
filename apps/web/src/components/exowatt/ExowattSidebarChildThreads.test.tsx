import { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { ExowattSidebarChildList } from "./ExowattSidebarChildThreads";
import { makeExowattSidebarThread as makeThread } from "./exowattSidebarTestFixtures";
import type { ExowattSidebarOrigin } from "./exowattSidebarProvenance";

let renderer: ReactTestRenderer | null = null;
afterEach(() => {
  if (renderer !== null) act(() => renderer?.unmount());
  renderer = null;
});

describe("ExowattSidebarChildList", () => {
  it("links a flattened grandchild to its actual parent, without a chip on the direct child", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const root = makeThread({ id: "root" });
    const middle = makeThread({ id: "middle" });
    const grandchild = makeThread({ id: "grandchild" });
    const originByKey = new Map<string, ExowattSidebarOrigin>([
      [
        "local:grandchild",
        { environmentId: root.environmentId, id: middle.id, title: middle.title },
      ],
    ]);
    const onOpenChild = vi.fn();
    act(() => {
      renderer = create(
        <ExowattSidebarChildList
          nesting={{
            children: [middle, grandchild],
            originByKey,
            summary: { count: 2, running: 0, needsUser: 0, latestActivityMs: 0 },
            expanded: true,
            activeChildKey: null,
            onToggle: vi.fn(),
          }}
          onOpenChild={onOpenChild}
        />,
      );
    });
    const rows = renderer!.root.findAllByProps({ "data-testid": "exowatt-sidebar-subagent-row" });
    expect(rows[0]!.findAllByType("a")).toHaveLength(0);
    const link = rows[1]!.findByType("a");
    expect(link.props.title).toBe("via middle");
    const event = {
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    act(() => link.props.onClick(event));
    expect(onOpenChild).toHaveBeenCalledWith({
      environmentId: root.environmentId,
      threadId: middle.id,
    });
    expect(event.stopPropagation).toHaveBeenCalledOnce();
  });
});
