import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { ExowattSidebarChildList } from "./ExowattSidebarChildThreads";
import { makeExowattSidebarThread as makeThread } from "./exowattSidebarTestFixtures";
import type { ExowattSidebarOrigin } from "./exowattSidebarProvenance";

describe("ExowattSidebarChildList", () => {
  it("marks remote child rows and links a flattened grandchild to its actual parent", async () => {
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
    const onParentRowClick = vi.fn();
    await using screen = await render(
      <div role="presentation" onClick={onParentRowClick}>
        <ExowattSidebarChildList
          nesting={{
            children: [middle, grandchild],
            originByKey,
            summary: { count: 2, running: 0, needsUser: 0, latestActivityMs: 0 },
            expanded: true,
            activeChildKey: null,
            onToggle: vi.fn(),
          }}
          remoteMachine={{ kind: "linux", label: "Devbox" }}
          onOpenChild={onOpenChild}
        />
      </div>,
    );

    const rows = screen.container.querySelectorAll('[data-testid="exowatt-sidebar-subagent-row"]');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.getAttribute("aria-label")).toContain("On Devbox");
    expect(
      rows[0]!.querySelector('[data-testid="exowatt-sidebar-subagent-machine"]'),
    ).not.toBeNull();
    expect(rows[0]!.querySelectorAll("a")).toHaveLength(0);
    const link = rows[1]!.querySelector("a")!;
    expect(link.getAttribute("aria-label")).toBe("Open origin thread: middle");

    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(() => {
      link.dispatchEvent(event);
    });
    expect(onOpenChild).toHaveBeenCalledOnce();
    expect(onOpenChild).toHaveBeenCalledWith({
      environmentId: root.environmentId,
      threadId: middle.id,
    });
    expect(event.defaultPrevented).toBe(true);
    expect(onParentRowClick).not.toHaveBeenCalled();
  });
});
