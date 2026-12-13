# Command palette

One dialog for running actions, jumping to threads/projects, changing theme and adding projects; it also hosts the file picker and project content search.

## What exists

- root: placeholder "Search commands, projects, and threads..."; groups "Actions" and "Recent Threads"; typing ranks "Suggestions", "Threads" (titles + message content), "Projects", "Settings"; empty "No matching commands, projects, or threads."
- actions-only: a query starting with `>` keeps only "Actions" ("No matching actions.").
- actions: e.g. "New thread in...", "New thread without a project", "Find in current thread", "Copy thread link", "Share with guest", "Go to file", "Search project contents", "Add project", "Open pull requests", "Open usage", "Open settings", "Pin project" / "Unpin project", "Project settings", "Change theme", "Change appearance", "Toggle theme editor"; rows show their shortcut.
- submenus: "New thread in..." (group "Projects"), "Change theme" (theme cards), "Change appearance" (System / Light / Dark), "P3 Code" menu (`exowattPaletteMenu.tsx`): "Go to" (settings, usage, pull requests, what's new), "This thread", "About" ("About P3 Code" copies the version, logs).
- add-project: entry view "Add existing project" / sources "Local folder", "New project", clone from a remote URL (Enter steps through "Lookup" → "Select where to clone"); typing a path (`~/…`) browses folders, Tab completes, Enter adds; multiple environments show an "Environments" group (`CommandPaletteAddProject.tsx`).
- child-modes: "File picker" (`mod+p`) and "Search project contents" (`mod+shift+f`) reuse the same dialog; Escape returns to the command list instead of closing.
- drag: press-and-drag a thread result (mouse, 6px) closes the palette and drops the thread onto the composer as context (`CommandPalette.drag.ts`).

## How a user reaches it

`mod+k` toggles it (`commandPalette.toggle`, not while a terminal is focused). `mod+alt+a` opens "Change theme". The empty-state "Add project" button and the sidebar "Add project" icon open the add-project view; the sidebar "New thread" opens "New thread in..." when it cannot pick a project; the phone sidebar "More" opens the P3 Code menu.

## Drive it with the Browser panel

- Open: `preview_act` press `Control+k`; `preview_wait_for` selector `[data-command-palette]` (dialog "Command palette", `data-palette-mode="command"`).
- Search: type into the combobox, ArrowDown/ArrowUp move the highlight, Enter runs it; assert the palette closes and the URL/state changed (e.g. thread route, `/settings`).
- Submenu: Enter on "Change appearance", assert the "Back" button; Backspace on an empty query (or "Back") pops to root; Escape closes.
- Appearance: pick "Dark" in "Change appearance", then `preview_evaluate` `document.documentElement.classList.contains("dark")`; reload to prove it persisted; switch back.
- Add project cancel path: open add-project, type a path, Escape; assert no new project in the sidebar. Error path: a relative path with no active project shows "Relative paths require an active project."
- File modes: `Control+p` → dialog "File picker" (`data-palette-mode="files"`); Escape lands back in the command list.

## Gotchas

- Placeholders change per view ("Search...", "Enter path (e.g. ~/projects/my-app)", "Project name"); target the combobox, not placeholder text.
- Message-content thread search is async ("Searching thread messages…"); wait before asserting no results.
- The palette is not mounted on `/pair` and other standalone pages; open requests there are dropped.
- Adding, cloning or creating a project writes real data (and clone/"Create private repository" can hit GitHub): archive test projects, never create real repos.
- "Restart all phi sessions", "Share with guest" and copy-link actions have real side effects; do not run them casually.
