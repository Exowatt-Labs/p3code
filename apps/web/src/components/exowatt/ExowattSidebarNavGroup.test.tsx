import { BotIcon, PaintbrushIcon } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { SidebarProvider } from "../ui/sidebar";
import { ExowattSidebarNavGroup } from "./ExowattSidebarNavGroup";

describe("ExowattSidebarNavGroup", () => {
  it("renders multiple fixed entries with one active row", () => {
    const html = renderToStaticMarkup(
      <SidebarProvider>
        <ExowattSidebarNavGroup
          entries={[
            {
              id: "customize",
              label: "Customize",
              icon: PaintbrushIcon,
              isActive: true,
              onSelect: () => undefined,
            },
            {
              id: "agents",
              label: "Agents",
              icon: BotIcon,
              isActive: false,
              onSelect: () => undefined,
            },
          ]}
        />
      </SidebarProvider>,
    );

    expect(html).toContain('aria-label="P3 navigation"');
    expect(html).toContain("Customize");
    expect(html).toContain("Agents");
    expect(html).toContain('aria-current="page"');
    expect(html.match(/data-sidebar="menu-item"/g)).toHaveLength(2);
  });

  it("uses default sidebar rows so density settings apply", () => {
    const html = renderToStaticMarkup(
      <html data-exowatt-sidebar-density="compact">
        <body>
          <SidebarProvider>
            <ExowattSidebarNavGroup
              entries={[
                {
                  id: "customize",
                  label: "Customize",
                  icon: PaintbrushIcon,
                  isActive: false,
                  onSelect: () => undefined,
                },
              ]}
            />
          </SidebarProvider>
        </body>
      </html>,
    );

    expect(html).toContain('data-exowatt-sidebar-density="compact"');
    expect(html).toContain('data-size="default"');
  });
});
