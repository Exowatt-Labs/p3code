# Settings

The Settings modal: grouped section nav, settings search, the project/environment scope picker, and the generic preference pages.

## What exists

- shell: `AppRouteModal` "Settings" with nav "Settings sections", breadcrumb header and a "Close" button (`routes/_chat.settings.tsx`, `SettingsSidebarNav.tsx`).
- nav-groups (`SETTINGS_NAV_GROUPS`): General, Customize, Chat, Diffs & pull requests, Keybindings, Voice, SnapShots · Agents: Providers, Threads, Browser, Devices, Scheduled tasks · Code: Projects, Source control, Worktrees · Connections: Environments, Sharing & access, Secrets (flagged) · Maintenance, Labs, About, Archive.
- search: combobox "Search settings" → listbox "Settings search results" (row title + section label) or status "No settings found"; covers rows and every keybinding command (`settingsSearch.ts`).
- scope: sentence "Applying settings for [Project scope] across/on [Environment scope] [Checkout scope]"; URL search `project`, `machine`, `checkout`, kept while you move between pages. Hidden on device-only pages (General, Chat, Diffs, Customize, SnapShots, Environments, Access, About).
- general: Notifications, Sidebar, Confirmations, Display; header "Restore device defaults" (disabled until something changed).
- chat: Composer, Follow-ups, Activity, Screen reader. diffs: Diffs, Pull requests. voice: Input (Microphone, Dictation shortcut), Transcription. snapshots: capture toggle + shortcut (desktop only).
- keybindings: "Search keybindings", "Add keybinding", "Open keybindings.json"; per row "Edit shortcut for <cmd>: <keys>", capture input "Keybinding for <cmd>" (placeholder "Press shortcut"), "Edit when clause for …", menu "Actions for <cmd>" → "Reset to default" / "Remove"; warning "Conflicts with <cmd>."
- threads: New projects, Snooze, Usage limits, Auto-settle, Text generation (scoped server settings).
- browser: Agent access, Browsing, Recordings; most rows say "Only available in the desktop app." on web.
- projects: per-project name, icon, checkouts, actions; without a project shows "Choose a project to manage its name, icon, checkouts and actions."
- source-control (Server environment, Source control providers); worktrees (Creation, Branches). maintenance: Updates, Background activity ("Keep awake while agents work"), Diagnostics link → `/settings/diagnostics` (Live Processes, Resource History, Trace Diagnostics, failures/spans).
- labs: "Beta" rows (e.g. "Boring sidebar (group by project)") plus P3 experimental toggles. about: App, Legal → `/settings/open-source-licenses`.
- archive: "Archived threads" rows with "Unarchive <title>" and "Delete <title>" buttons (also on right-click); empty "No archived threads" (`ArchivedThreadsPanel.tsx`).
- Owned elsewhere: Customize → [customize.md](customize.md); Providers → [providers-and-usage.md](providers-and-usage.md); Scheduled tasks → [scheduled-tasks.md](scheduled-tasks.md); Environments/Access/Secrets and Devices have their own feature files.

## How a user reaches it

- `mod+,` (`settings.open`) or command palette (`mod+k`) "Open settings"; `/settings` redirects to `/settings/general`.
- Old paths redirect: `/settings/appearance`→customize, `/settings/integrations`→browser, `/settings/storage`→maintenance, `/settings/beta`→labs. Deep link a row with `/settings/<page>#<row-id>`.

## Drive it with the Browser panel

- Nav: click a button with `data-settings-section="/settings/<page>"`; assert `aria-current="page"` and the URL (`preview_wait_for` url).
- Search: `preview_act` press `/` (not in an input) or `Control+f`/`Meta+f` → focus lands in "Search settings"; type, ArrowDown/Enter or click an option (`id=settings-search-result-<id>`).
- After a jump: assert URL path, then that the target row is focused / has class `settings-search-target-pulse` (`preview_evaluate` on `document.activeElement`); the hash clears itself once handled.
- Escape clears the query; nonsense query → assert "No settings found".
- Scope: open "Project scope: <label>" / "Environment scope: <label>" menus, pick an item, assert URL `?project=`/`?machine=` and that it survives clicking another nav section.
- Keybindings: click "Edit shortcut for …", `preview_act` press a chord, click "Save", assert the pill; a taken chord shows "Conflicts with …". Clean up with "Actions for <cmd>" → "Reset to default"/"Remove". Reload to confirm persistence.
- Archive: archive a test thread first, then "Unarchive <title>"; assert the row leaves and the thread is back in the sidebar.
- Toggle any switch, reload, assert it persisted; "Restore device defaults" resets General.
- `preview_resize` to a phone preset: nav becomes an icon rail; use the "Search settings" icon button and assert labels are sr-only.

## Gotchas

- Scope-required targets render a notice instead of the page ("… is not available for the selected target. Choose its owning scope to continue.").
- Server-scoped rows need a connected environment ("Reconnect <env> to change its settings.").
- `/` and `Mod+F` are ignored inside inputs, dialogs and the keybinding capture field (`data-keybinding-capture`).
- In a browser tab some chords are taken by the browser ("The desktop app receives them all."); SnapShots, Browsing and Recordings rows are desktop-only (`isElectron`).
- Archive "Delete" is permanent after a confirm; only delete threads the test created. Revert changed settings and keybindings.
