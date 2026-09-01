import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

const routerState = vi.hoisted(() => ({
  pathname: "/customize",
  navigate: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  useLocation: ({ select }: { select: (location: { pathname: string }) => string }) =>
    select({ pathname: routerState.pathname }),
  useRouter: () => ({ navigate: routerState.navigate }),
}));

import { SidebarProvider } from "../ui/sidebar";
import { ExowattSidebarProductNav } from "./ExowattSidebarProductNav";

describe("ExowattSidebarProductNav", () => {
  it("renders Agents and Customize rows without any caller wiring", () => {
    const html = renderToStaticMarkup(
      <SidebarProvider>
        <ExowattSidebarProductNav />
      </SidebarProvider>,
    );

    expect(html).toContain('aria-label="P3 navigation"');
    expect(html).toContain("Agents");
    expect(html).toContain("Customize");
    expect(html.match(/data-sidebar="menu-item"/g)).toHaveLength(2);
  });

  it("marks the row matching the current route as active", () => {
    routerState.pathname = "/agents";
    const html = renderToStaticMarkup(
      <SidebarProvider>
        <ExowattSidebarProductNav />
      </SidebarProvider>,
    );

    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    // Agents renders before Customize, so the single active marker must sit
    // before the Agents label and Customize must not carry one.
    expect(html.indexOf('aria-current="page"')).toBeLessThan(html.indexOf("Agents"));
    expect(html.slice(html.indexOf("Agents"))).not.toContain('aria-current="page"');
  });
});
