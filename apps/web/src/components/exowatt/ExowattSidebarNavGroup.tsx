import type { LucideIcon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";

export interface ExowattSidebarNavEntry {
  readonly id: string;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly isActive: boolean;
  readonly onSelect: (event: ReactMouseEvent<HTMLElement>) => void;
  /** Shown as the native tooltip so rows stay label-only like Cursor's. */
  readonly shortcutLabel?: string | null | undefined;
  readonly disabled?: boolean | undefined;
  readonly testId?: string | undefined;
}

export function ExowattSidebarNavGroup({
  entries,
  ariaLabel = "P3 navigation",
}: {
  readonly entries: ReadonlyArray<ExowattSidebarNavEntry>;
  readonly ariaLabel?: string;
}) {
  if (entries.length === 0) return null;

  return (
    <nav aria-label={ariaLabel} className="py-1" data-exowatt-sidebar-nav="">
      {/* Tighter row rhythm than SidebarMenu's gap-1 (Cursor-style top nav). */}
      <ul
        className="flex w-full min-w-0 flex-col gap-px"
        data-sidebar="menu"
        data-slot="sidebar-menu"
      >
        {entries.map((entry) => {
          const Icon = entry.icon;
          return (
            <SidebarMenuItem key={entry.id}>
              <SidebarMenuButton
                aria-current={entry.isActive ? "page" : undefined}
                aria-keyshortcuts={entry.shortcutLabel ?? undefined}
                title={entry.shortcutLabel ? `${entry.label} (${entry.shortcutLabel})` : undefined}
                isActive={entry.isActive}
                disabled={entry.disabled}
                data-testid={entry.testId}
                onClick={entry.onSelect}
              >
                <Icon />
                <span>{entry.label}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
      </ul>
    </nav>
  );
}
