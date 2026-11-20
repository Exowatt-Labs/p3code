# Right panel and terminal

Tabbed workspace panel beside the chat (`RightPanelTabs.tsx`, state in `rightPanelStore.ts`), plus the per-thread terminal drawer (`ThreadTerminalDrawer.tsx`).

## What exists

- surfaces: Hub, Browser, Terminal, Files, Diff, Pull request (`#123`), Linked pull requests, Device, Side chat, single file tabs; unavailable ones show a reason tooltip.
- launcher: empty panel shows "Open a surface" with letter keys H B T F D P L M S; "Add panel surface" (+) menu lists the same; Browser has a profile submenu when there are 2+ profiles.
- close: tab close button "Close <title>", middle-click, right-click menu "Close" / "Close others" / "Close to the right" / "Close all" (+ "Rename" for device, "Copy path" for files, "Mute tab" for audible browser tabs).
- reopen: `view.reopenClosed` restores the last closed tab or browser session (last 20, persisted; terminals and incognito tabs are not kept).
- reorder + overflow: drag tabs horizontally; "Scroll tabs left" / "Scroll tabs right" appear when tabs overflow.
- resize: unlabeled `role="separator"` on the panel's left edge, drag only; width persists per thread (`t3code:preview-panel-width:<threadKey>`), min 360px.
- sheet: at ≤980px wide the panel becomes a right sheet (`RightPanelSheet.tsx`, title "Workspace panel"); no resize handle there.
- terminal drawer: bottom drawer with drag-resize top edge; empty state "No terminal sessions for this thread yet." + "New Terminal".
- terminals: actions "Split Terminal Horizontally", "Split Terminal Vertically", "New Terminal", "Close Terminal" (labels include shortcuts); max 4 per split group; groups list as "Single" / "Side by side" / "Stacked"; default labels "Terminal N".
- terminal context menu: "Copy", "Paste", "Select all", "Add to chat", "Jump to latest".
- terminal links: URLs open in the in-app Browser when available and the link-target preference is the app, else the system browser; mod+click forces the system browser; file paths open in the preferred editor.

## How a user reaches it

- Header toggles: "Toggle right panel" (`data-right-panel-toggle`), "Toggle terminal drawer".
- Keys: `mod+alt+b` panel toggle, `mod+t` new surface (panel open, terminal unfocused), `mod+w` close tab (or terminal when focused), `mod+shift+t` reopen, `mod+alt+h` Hub, `mod+j` terminal drawer; in a focused terminal `mod+d` split, `mod+shift+d` split vertically, `mod+n` new, `mod+w` close (`packages/shared/src/keybindings.ts`).

## Drive it with the Browser panel

- `preview_snapshot`, click "Toggle right panel"; assert "Open a surface" heading; `preview_act` press `t` on it and assert a terminal tab appears.
- Active tab: `[data-active-tab="true"]`; panel body: `[data-right-panel-surface-content]`; inline vs maximized: `data-preview-panel-mode`, `data-preview-panel-maximized`.
- Close via "Close <title>", then press `mod+shift+t` (Control on Linux) and assert the tab is back; reload to check tabs and width persist.
- Context menu: `preview_act` click with `button: "right"` on a tab; in the web build it is a DOM menu, so menu items show in the snapshot.
- Resize: `preview_act` drag the separator, then read the panel width with `preview_evaluate`.
- Sheet: `preview_resize` to a phone preset, open the panel, assert the sheet; closing it must clear the panel's open state.
- Terminal close asks "Close terminal "Terminal 1"?" with Cancel / Confirm; test both.
- Terminal output is drawn on a canvas (`aria-hidden`); type into "Terminal input", then check output with `preview_snapshot` `includeImage: true`. Root: `[data-thread-terminal-drawer]`, `data-terminal-owner="drawer"|"right-panel"`.

## Gotchas

- Shortcuts are skipped while menus/dialogs are open or focus is in an input; `mod+d` is diff toggle unless the terminal has focus.
- The tab strip is hover-styled; close buttons sit over the tab icon, so snapshot for refs instead of guessing coordinates.
- Terminal and Files need a project thread; Diff needs a Git server thread; Side chat needs a first message; Browser needs a preview-capable environment.
- Drawers stay mounted for up to 10 hidden threads, so switching threads must keep sessions; closing a terminal kills its process.
- Close terminals you opened; they run real shells on the dev machine.
