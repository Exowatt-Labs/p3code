import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

const testState = vi.hoisted(() => ({
  pathname: "/",
  navigate: vi.fn(),
  openCommandPalette: vi.fn(),
  startNewThreadFromContext: vi.fn(),
  handleNewThread: vi.fn(),
  defaultProjectRef: { environmentId: "env-1", projectId: "project-1" } as unknown,
}));

vi.mock("@tanstack/react-router", () => ({
  useLocation: ({ select }: { select: (location: { pathname: string }) => string }) =>
    select({ pathname: testState.pathname }),
  useRouter: () => ({ navigate: testState.navigate }),
}));
vi.mock("../../commandPaletteBus", () => ({
  openCommandPalette: testState.openCommandPalette,
}));
vi.mock("../../lib/chatThreadActions", () => ({
  startNewThreadFromContext: testState.startNewThreadFromContext,
}));
vi.mock("../../hooks/useHandleNewThread", () => ({
  useHandleNewThread: () => ({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: testState.defaultProjectRef,
    handleNewThread: testState.handleNewThread,
    routeThreadRef: null,
  }),
}));

import { SidebarProvider } from "../ui/sidebar";
import { ExowattSidebarTopNav } from "./ExowattSidebarTopNav";

function render() {
  return renderToStaticMarkup(
    <SidebarProvider>
      <ExowattSidebarTopNav newThreadShortcutLabel="⇧⌘N" searchShortcutLabel="⌘K" />
    </SidebarProvider>,
  );
}

describe("ExowattSidebarTopNav", () => {
  it("renders the Cursor-ordered rows: New Chat, Search, Agents, Customize", () => {
    const html = render();
    const labels = [...html.matchAll(/<span>([^<]+)<\/span>/g)].map((match) => match[1]);
    expect(labels).toEqual(["New Chat", "Search", "Agents", "Customize"]);
    expect(html.match(/data-sidebar="menu-item"/g)).toHaveLength(4);
  });

  it("exposes shortcuts as tooltips instead of inline kbd chips", () => {
    const html = render();
    expect(html).toContain('title="New Chat (⇧⌘N)"');
    expect(html).toContain('title="Search (⌘K)"');
    expect(html).not.toContain("<kbd");
  });

  it("keeps the Search row reachable by the upstream command palette test id", () => {
    expect(render()).toContain('data-testid="command-palette-trigger"');
  });

  it("disables New Chat when no project can receive the thread", () => {
    testState.defaultProjectRef = null;
    const html = render();
    const newChat = html.slice(0, html.indexOf("New Chat"));
    expect(newChat).toContain("disabled");
    testState.defaultProjectRef = { environmentId: "env-1", projectId: "project-1" };
  });

  it("marks the Customize row active on its route", () => {
    testState.pathname = "/customize";
    const html = render();
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html.indexOf('aria-current="page"')).toBeGreaterThan(html.indexOf("Agents"));
    testState.pathname = "/";
  });
});
