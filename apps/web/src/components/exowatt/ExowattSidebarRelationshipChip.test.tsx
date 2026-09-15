import {
  act,
  type ComponentProps,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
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

async function renderChip(
  overrides: Partial<ComponentProps<typeof ExowattSidebarRelationshipChip>> = {},
) {
  const onNavigate = vi.fn();
  let renderer: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      <ExowattSidebarRelationshipChip
        origin={origin}
        originThread={null}
        createdBy={[createdThread]}
        currentProjectId="project-a"
        density="comfortable"
        projectTitleByKey={new Map([["env-2:project-b", "Other project"]])}
        onNavigate={onNavigate}
        {...overrides}
      />,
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
