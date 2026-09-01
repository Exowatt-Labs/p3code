import type { LucideIcon } from "lucide-react";

import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";

export interface ExowattSidebarNavEntry {
  readonly id: string;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly isActive: boolean;
  readonly onSelect: () => void;
}

export function ExowattSidebarNavGroup({
  entries,
}: {
  readonly entries: ReadonlyArray<ExowattSidebarNavEntry>;
}) {
  if (entries.length === 0) return null;

  return (
    <nav aria-label="P3 navigation" className="py-1" data-exowatt-sidebar-nav="">
      <SidebarMenu className="gap-px">
        {entries.map((entry) => {
          const Icon = entry.icon;
          return (
            <SidebarMenuItem key={entry.id}>
              <SidebarMenuButton
                aria-current={entry.isActive ? "page" : undefined}
                isActive={entry.isActive}
                onClick={entry.onSelect}
              >
                <Icon />
                <span>{entry.label}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    </nav>
  );
}
