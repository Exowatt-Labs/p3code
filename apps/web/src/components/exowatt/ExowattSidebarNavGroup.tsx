import type { LucideIcon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";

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
      <SidebarMenu className="gap-px">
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
      </SidebarMenu>
    </nav>
  );
}
