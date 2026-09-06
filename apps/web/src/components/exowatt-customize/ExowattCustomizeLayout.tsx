import { Link, useLocation } from "@tanstack/react-router";
import {
  BlocksIcon,
  CableIcon,
  PaintbrushIcon,
  PawPrintIcon,
  PuzzleIcon,
  WandSparklesIcon,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { SidebarInset } from "../ui/sidebar";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

export type ExowattCustomizePath =
  | "/customize/appearance"
  | "/customize/pets"
  | "/customize/mcp"
  | "/customize/skills"
  | "/customize/plugins"
  | "/customize/extensions";

interface CustomizeSection {
  readonly label: string;
  readonly to: ExowattCustomizePath;
  readonly icon: LucideIcon;
}

export const EXOWATT_CUSTOMIZE_SECTIONS: ReadonlyArray<CustomizeSection> = [
  { label: "Appearance", to: "/customize/appearance", icon: PaintbrushIcon },
  { label: "Pets", to: "/customize/pets", icon: PawPrintIcon },
  { label: "MCP", to: "/customize/mcp", icon: CableIcon },
  { label: "Skills", to: "/customize/skills", icon: WandSparklesIcon },
  { label: "Plugins", to: "/customize/plugins", icon: BlocksIcon },
  { label: "Extensions", to: "/customize/extensions", icon: PuzzleIcon },
];

function sectionLabel(pathname: string): string {
  return (
    EXOWATT_CUSTOMIZE_SECTIONS.find((section) => pathname === section.to)?.label ?? "Appearance"
  );
}

export function ExowattCustomizeLayout({ children }: { readonly children: ReactNode }) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const currentSection = sectionLabel(pathname);

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground isolate">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
        <WorkspacePageHeader electron={isElectron}>
          <WorkspaceBreadcrumb ariaLabel="Customize breadcrumb">
            <WorkspaceBreadcrumbItem>Customize</WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator />
            <WorkspaceBreadcrumbItem current>
              <h1>{currentSection}</h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
        </WorkspacePageHeader>

        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <nav
            aria-label="Customize sections"
            className="shrink-0 border-b border-border bg-sidebar/45 px-3 py-2 md:w-44 md:border-r md:border-b-0 md:px-2 md:py-4"
          >
            <div className="flex gap-1 overflow-x-auto md:flex-col md:overflow-visible">
              {EXOWATT_CUSTOMIZE_SECTIONS.map((section) => {
                const Icon = section.icon;
                const active = pathname === section.to;
                return (
                  <Link
                    key={section.to}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex h-8 shrink-0 items-center gap-2 rounded-md px-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-foreground",
                      active && "bg-sidebar-accent text-sidebar-accent-foreground",
                    )}
                    to={section.to}
                  >
                    <Icon className="size-4" />
                    <span>{section.label}</span>
                  </Link>
                );
              })}
            </div>
          </nav>
          <main className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</main>
        </div>
      </div>
    </SidebarInset>
  );
}
