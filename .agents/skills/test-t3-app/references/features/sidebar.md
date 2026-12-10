# Sidebar

Left rail of the chat shell: thread search, project scope, sort/filter, the thread list (Pinned, active, Snoozed, Settled), row actions, and the footer (P3 Cloud, undo, updates).

## What exists

- header: textbox "Search threads", "Filter threads by project" combobox (shift+click adds projects; "All projects" clears), "Sort and filter threads" menu, "Add project", "New thread" (`SidebarThreadHeader.tsx`).
- search: matches titles and messages; listbox "Thread search results"; ArrowUp/Down + Enter opens, Escape clears; empty "No threads found".
- view-menu: "Sort active threads" (Last activity / Created / Name / Status / "Manual (drag to arrange)"), "Direction", "Sort projects" (when grouped), "Active within", "This device only", "Needs me only", "Hide settled", "Reset filters" (`ExowattSidebarThreadViewControl.tsx`).
- rows: card rows (`data-testid="sidebar-row-card"`) for pinned/active/working, slim rows (`sidebar-row-slim`) for parked; `data-sidebar-row=<env:thread>`, aria-label "<title>, <status>, <project>", `aria-current=page` when open; status text "Working" / "Waiting" / "Approval" / "Input" / "Limited" / "Failed"; "Pinned", "Unsent draft" markers; hover shows a `ThreadHoverCard` to the right.
- row-actions: hover buttons "Settle thread" / "Un-settle thread", "Snooze thread" (presets + "Custom…"), "Wake thread now", "Unpin thread".
- rename: double-click a row → textbox "Thread title"; Enter commits, Escape cancels; empty title warns "Thread title cannot be empty".
- context-menu: right-click a row: "Find in thread", "Pin thread", "Settle thread", "Snooze", "Rename thread", "Regenerate title", "Mark unread", "Share with guest", "Filter by <project>", "Turn into project", "Auto-settle behavior", "Copy" (Path / Branch / Thread / Thread ID), "Project settings", "Archive thread" (disabled while running), "Delete".
- multi-select: mod+click toggles, shift+click selects a range; right-click shows bulk "Settle (N)", "Snooze (N)", "Mark unread (N)", "Delete (N)".
- shelves: "Snoozed" / "Settled" collapsible shelves (`sidebar-snoozed-shelf-toggle`, `sidebar-settled-shelf-toggle`); "Show N more" pages older settled threads.
- grouping: `/settings/customize` "Sidebar" section: "Sidebar density" (Comfortable/Compact; compact makes every row slim), "Group threads by project" (sections with toggle `exowatt-sidebar-project-section-toggle` and grip "Drag <name> to reorder projects").
- drag: in Manual sort, drag rows to reorder or onto the Settled shelf; drop OS folders on the sidebar to add a project (desktop only); drag a row onto the composer to attach it as context.
- undo: footer notice "<action>, Undo" after settle/snooze etc.; `mod+z` (`thread.undo`, not in a text field).
- footer: P3 Cloud row ("P3 Cloud: …"), update pill ("Update available" / "Check for updates", Electron or when update-everything runs), provider update pill (dismiss "Dismiss provider update notice"). No settings button: use the palette's "P3 Code" menu or `mod+,`.
- delegated/child threads nest under parents: see [child-tasks.md](child-tasks.md).

## How a user reaches it

Always visible in `/_chat` routes. `mod+b` toggles it (`sidebar.toggle`); `mod+n` new thread (`chat.new`), `mod+shift+n` new thread in current project; `mod+1..9` jump to thread, `mod+shift+[` / `mod+shift+]` previous/next; `mod+shift+p` pin, `mod+shift+s` settle.

## Drive it with the Browser panel

- `preview_snapshot`; target rows by aria-label (starts with the thread title) or `[data-sidebar-row]`. Click a row, `preview_wait_for` URL `/<envId>/<threadId>`.
- Search: type into "Search threads", assert "Thread search results" options, press Escape, assert the full list returns.
- Filter: open "Sort and filter threads", tick "Hide settled"; assert the trigger gets `data-filtered` and `exowatt-sidebar-filter-badge`; reload to prove it persisted; then "Reset filters".
- Context menu: `preview_act` with a right-click on the row (web uses a DOM `role="menu"` fallback; Electron uses a native menu you cannot snapshot).
- Settle round trip: hover the row, click "Settle thread", assert it moves under "Settled", click the footer "Undo", assert it returns.
- Toggle: press `Control+b` (Linux) and assert the `[data-slot="sidebar"]` `data-state` flips between expanded/collapsed.
- Narrow: `preview_resize` to a phone preset; the sidebar becomes a sheet opened by "Toggle main sidebar"; selecting a thread closes it; footer shows "More" (opens the P3 Code palette menu).

## Gotchas

- Row action buttons are hover-only (`preview_act` hover first); pointer-coarse layouts hide some counts.
- Settle/snooze/pin are optimistic; reload to confirm the server accepted them.
- The list is virtualized and settled threads page in: off-screen rows may be absent from the snapshot.
- Drag uses a pointer sensor (6px threshold), not HTML5 drag; if `preview_act` drag does not move the row, report drag as untested.
- Snoozing/settling in tests changes real `.t3` state: wake/un-settle what you touched; "Delete" is permanent, "Share with guest" creates a live link.
