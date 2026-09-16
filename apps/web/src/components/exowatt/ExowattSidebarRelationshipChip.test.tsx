import {
  act,
  type ComponentProps,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("../ui/popover", async () => {
  const React = await import("react");
  const PopoverContext = React.createContext({
    open: false,
    setOpen: (_open: boolean) => {},
  });

  function Popover(props: { readonly children: ReactNode }) {
    const [open, setOpen] = React.useState(false);
    return (
      <PopoverContext.Provider value={{ open, setOpen }}>{props.children}</PopoverContext.Provider>
    );
  }

  function PopoverTrigger(props: {
    readonly render: ReactElement<Record<string, unknown>>;
    readonly children: ReactNode;
    readonly openOnHover?: boolean;
  }) {
    const { setOpen } = React.useContext(PopoverContext);
    const existingMouseEnter = props.render.props.onMouseEnter as
      | ((event: MouseEvent) => void)
      | undefined;
    return React.cloneElement(props.render, {
      onMouseEnter: (event: MouseEvent) => {
        existingMouseEnter?.(event);
        if (props.openOnHover) setOpen(true);
      },
      children: props.children,
    });
  }

  function PopoverPopup(props: { readonly children: ReactNode }) {
    const { open } = React.useContext(PopoverContext);
    return open ? <div data-testid="relationship-popup">{props.children}</div> : null;
  }

  return { Popover, PopoverTrigger, PopoverPopup };
});

import { ExowattSidebarRelationshipChip } from "./ExowattSidebarRelationshipChip";

const origin = {
  threadId: "steward",
  title: "Steward thread",
  projectId: "project-a",
  sameProject: true,
} as const;

const createdThread = {
  id: "worker-1",
  title: "Worker 1",
  projectId: "project-b",
  environmentId: "env-2",
} as const;

function textContent(node: ReactTestInstance): string {
  return node.children
    .map((child) => (typeof child === "string" ? child : textContent(child)))
    .join("");
}

async function renderChip(
  overrides: Partial<ComponentProps<typeof ExowattSidebarRelationshipChip>> = {},
  rowVariant?: "card" | "slim",
) {
  const onNavigate = vi.fn();
  let renderer: ReactTestRenderer;
  await act(async () => {
    const chip = (
      <ExowattSidebarRelationshipChip
        origin={origin}
        originThread={null}
        createdBy={[createdThread]}
        currentProjectId="project-a"
        density="comfortable"
        projectTitleByKey={new Map([["env-2:project-b", "Other project"]])}
        onNavigate={onNavigate}
        {...overrides}
      />
    );
    renderer = create(
      rowVariant ? (
        <div
          data-testid={rowVariant === "card" ? "sidebar-row-card" : "sidebar-row-slim"}
          className="flex min-w-0 items-center"
        >
          <span data-testid="sidebar-title" className="min-w-0 flex-1 truncate">
            A very long thread title that must remain truncated
          </span>
          {chip}
        </div>
      ) : (
        chip
      ),
    );
  });
  return { onNavigate, renderer: renderer! };
}

let renderer: ReactTestRenderer | null = null;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(() => {
  if (renderer !== null) act(() => renderer!.unmount());
  renderer = null;
});

describe("ExowattSidebarRelationshipChip", () => {
  it("keeps the inline relationship metadata to fixed-width glyphs", async () => {
    const mounted = await renderChip();
    renderer = mounted.renderer;
    const chip = renderer.root.findByProps({ "data-exowatt-relationship-chip": "" });

    expect(chip.props.className).toContain("w-10");
    expect(chip.props.className).toContain("max-w-10");
    expect(chip.props.className).toContain("shrink-0");
    const inlineText = chip
      .findAllByProps({ "aria-hidden": true })
      .map((span) => span.children.join(""))
      .join("");
    expect(inlineText).toBe("↖↳ 1");
    expect(inlineText).not.toContain("Steward thread");
  });

  it("keeps long row titles flexible in both densities while the chip stays glyph-only", async () => {
    for (const density of ["compact", "comfortable"] as const) {
      const rowVariant = density === "compact" ? "slim" : "card";
      const mounted = await renderChip(
        {
          density,
          origin: {
            ...origin,
            title: "A very long origin title that belongs in the relationship popover",
          },
          createdBy: [{ ...createdThread, title: "A very long dispatched thread title" }],
        },
        rowVariant,
      );
      renderer = mounted.renderer;
      const chip = renderer.root.findByProps({ "data-exowatt-relationship-chip": "" });
      const title = renderer.root.findByProps({ "data-testid": "sidebar-title" });

      expect(
        renderer.root.findByProps({ "data-testid": `sidebar-row-${rowVariant}` }),
      ).toBeDefined();
      expect(textContent(chip)).toBe("↖↳ 1");
      expect(textContent(chip)).not.toContain("via");
      expect(chip.props.className).toContain("shrink-0");
      expect(chip.props.className).toContain("w-10");
      expect(chip.props.className).toContain("max-w-10");
      expect(title.props.className).toContain("truncate");
      expect(title.props.className).toContain("min-w-0");

      act(() => renderer!.unmount());
      renderer = null;
    }
  });

  it("opens its relationship popover on hover", async () => {
    const mounted = await renderChip();
    renderer = mounted.renderer;
    const chip = renderer.root.findByProps({ "data-exowatt-relationship-chip": "" });

    await act(async () => {
      chip.props.onMouseEnter({} as MouseEvent);
    });

    expect(renderer.root.findByProps({ "data-testid": "relationship-popup" })).toBeDefined();
    expect(
      renderer.root.findAll((node) => node.children.includes("Worker 1")).length,
    ).toBeGreaterThan(0);
  });

  it("navigates relationship links with their thread and environment", async () => {
    const mounted = await renderChip();
    renderer = mounted.renderer;
    const chip = renderer.root.findByProps({ "data-exowatt-relationship-chip": "" });
    await act(async () => chip.props.onMouseEnter({} as MouseEvent));
    const link = renderer.root.findByType("a");
    const event = {
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      preventDefault: vi.fn(),
      shiftKey: false,
      stopPropagation: vi.fn(),
    } as unknown as MouseEvent;

    await act(async () => link.props.onClick(event));

    expect(event.preventDefault).toHaveBeenCalled();
    expect(mounted.onNavigate).toHaveBeenCalledWith(createdThread);
  });

  it("keeps chip clicks and double-clicks inside the nested control", async () => {
    const mounted = await renderChip();
    renderer = mounted.renderer;
    const chip = renderer.root.findByProps({ "data-exowatt-relationship-chip": "" });
    const event = { stopPropagation: vi.fn() };

    chip.props.onClick(event);
    chip.props.onDoubleClick(event);

    expect(event.stopPropagation).toHaveBeenCalledTimes(2);
  });

  it("renders the generic label when only the origin ID is available", async () => {
    const mounted = await renderChip({ origin: { ...origin, title: null }, createdBy: [] });
    renderer = mounted.renderer;

    expect(JSON.stringify(renderer.toJSON())).toContain("via another thread");
  });
});
