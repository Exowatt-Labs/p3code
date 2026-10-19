import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { ExowattSidebarRelationshipChip } from "./ExowattSidebarRelationshipChip";
import type { ExowattSidebarOrigin } from "./exowattSidebarProvenance";

const origin = {
  environmentId: EnvironmentId.make("remote"),
  id: ThreadId.make("parent"),
  title: "The parent thread",
};

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

// The parent stands in for the sidebar row, which must never see the chip's events.
// Rest args rather than a default: an explicit `undefined` must mean "no lineage".
async function render(...args: [originOverride?: ExowattSidebarOrigin | undefined]) {
  const originOverride = args.length === 0 ? origin : args[0];
  const onNavigate = vi.fn();
  const onRowClick = vi.fn();
  const onRowKeyDown = vi.fn();
  await act(async () =>
    root.render(
      <div role="presentation" onClick={onRowClick} onKeyDown={onRowKeyDown}>
        <ExowattSidebarRelationshipChip origin={originOverride} onNavigate={onNavigate} />
      </div>,
    ),
  );
  return { onNavigate, onRowClick, onRowKeyDown };
}

function click(element: Element, init: MouseEventInit = {}) {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, ...init });
  act(() => {
    element.dispatchEvent(event);
  });
  return event;
}

describe("ExowattSidebarRelationshipChip", () => {
  it("keeps the inline label bounded and navigates to the origin without selecting the row", async () => {
    const { onNavigate, onRowClick, onRowKeyDown } = await render();
    const link = container.querySelector("a")!;
    expect(link.className).toContain("max-w-32");
    expect(link.getAttribute("href")).toBe("/remote/parent");
    expect(link.textContent).toContain("The parent thread");

    const event = click(link);
    expect(event.defaultPrevented).toBe(true);
    expect(onRowClick).not.toHaveBeenCalled();
    expect(onNavigate).toHaveBeenCalledWith({ environmentId: "remote", threadId: "parent" });

    act(() => {
      link.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onRowKeyDown).not.toHaveBeenCalled();
  });

  it("preserves modified links for opening in a new tab", async () => {
    const { onNavigate, onRowClick } = await render();
    const link = container.querySelector("a")!;
    // Keep the browser on the test page whatever the modifier would open.
    link.addEventListener("click", (event) => event.preventDefault());
    const event = click(link, { metaKey: true });
    expect(onNavigate).not.toHaveBeenCalled();
    expect(onRowClick).not.toHaveBeenCalled();
    expect(event.metaKey).toBe(true);
  });

  it("does not offer a broken link for an unavailable origin", async () => {
    await render({ ...origin, title: null });
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).toContain("another thread");
  });

  it("does not render a chip without lineage", async () => {
    await render(undefined);
    expect(container.querySelector("[data-exowatt-relationship-chip]")).toBeNull();
    expect(container.textContent).toBe("");
  });
});
