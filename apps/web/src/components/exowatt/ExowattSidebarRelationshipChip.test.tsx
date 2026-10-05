import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { ExowattSidebarRelationshipChip } from "./ExowattSidebarRelationshipChip";
import type { ExowattSidebarOrigin } from "./exowattSidebarProvenance";

const origin = {
  environmentId: EnvironmentId.make("remote"),
  id: ThreadId.make("parent"),
  title: "The parent thread",
};
let renderer: ReactTestRenderer | null = null;

afterEach(() => {
  if (renderer !== null) act(() => renderer?.unmount());
  renderer = null;
});

function render(originOverride: ExowattSidebarOrigin | undefined = origin) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onNavigate = vi.fn();
  act(() => {
    renderer = create(
      <ExowattSidebarRelationshipChip origin={originOverride} onNavigate={onNavigate} />,
    );
  });
  return { onNavigate, renderer: renderer! };
}

describe("ExowattSidebarRelationshipChip", () => {
  it("keeps the inline label bounded and navigates to the origin without selecting the row", () => {
    const { renderer, onNavigate } = render();
    const link = renderer.root.findByType("a");
    expect(link.props.className).toContain("max-w-32");
    expect(link.props.href).toBe("/remote/parent");
    expect(JSON.stringify(renderer.toJSON())).toContain("The parent thread");
    const event = {
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    act(() => link.props.onClick(event));
    expect(event.stopPropagation).toHaveBeenCalledOnce();
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(onNavigate).toHaveBeenCalledWith({ environmentId: "remote", threadId: "parent" });
    const key = { stopPropagation: vi.fn() };
    link.props.onKeyDown(key);
    expect(key.stopPropagation).toHaveBeenCalledOnce();
  });

  it("preserves modified links for opening in a new tab", () => {
    const { renderer, onNavigate } = render();
    const event = { metaKey: true, stopPropagation: vi.fn(), preventDefault: vi.fn() };
    renderer.root.findByType("a").props.onClick(event);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("does not offer a broken link for an unavailable origin", () => {
    const { renderer } = render({ ...origin, title: null });
    expect(renderer.root.findAllByType("a")).toHaveLength(0);
    expect(JSON.stringify(renderer.toJSON())).toContain("another thread");
  });

  it("does not render a chip without lineage", () => {
    const { renderer } = render();
    act(() =>
      renderer.update(<ExowattSidebarRelationshipChip origin={undefined} onNavigate={vi.fn()} />),
    );
    expect(renderer.toJSON()).toBeNull();
  });
});
