# Customize

Settings › Customize: P3's appearance, themes, pets and harness pages (MCP, Skills, Plugins, Extensions) behind one tab strip.

## What exists

- tab-strip: nav "Customize sections" with links "Appearance", "Pets", "MCP", "Skills", "Plugins", "Extensions"; active link has `aria-current="page"` (`ExowattCustomizeLayout`).
- appearance: mode group "Appearance mode" (System/Light/Dark), theme library cards (`data-theme-library-card=<id>`), "Interface" (Contrast, Glass opacity, Chat width, Effort display, Render math…), "Accent", "Sidebar", "Chat" sections.
- themes: "Create theme" opens the floating theme editor; "Add theme" opens dialog "Add a theme" (paste "Theme JSON", "Choose files", Open VSX search); per-card Duplicate/Edit/Export/Remove.
- pets: "Pets enabled" switch, "Pet size", "Cursor curiosity", "Installed pets" list (Select/Remove), "Install pet package" file input; overlay sprite "Move <name> pet" on every page.
- mcp: "Model Context Protocol" page: "Connectors" catalog ("Add to <harness>", "Keep P3 connected" + "Reconnect now"), one section per harness with "Add server", enable switch, "Connect" for login-needing servers.
- skills-plugins-extensions: per-harness asset inventory with status badge, "Open in editor", reveal, optional "Enable/Disable <name>" switch, "Refresh".
- use-in-another-app: wizard "Use T3 Code in another app (MCP) · <env>" (steps App → Access → Connect); command palette item "Use P3 Code in another app (MCP)".

## How a user reaches it

- `/settings/customize` (Appearance) and `/settings/customize/{pets,mcp,skills,plugins,extensions}`; settings nav label "Customize". `mod+,` opens settings.
- Old links redirect: `/settings/appearance` → `/settings/customize` (keeps hash), `/settings/pets` → pets, `/customize/<sub>` → matching settings page.
- Keys: `mod+alt+a` theme picker, `mod+alt+shift+a` cycle appearance, `mod+alt+shift+t` toggle theme editor, `mod+k` palette for the MCP wizard.
- MCP wizard also from `/settings/access` › "Use in another app (MCP)".

## Drive it with the Browser panel

- Navigate to `/settings/customize`, `preview_snapshot`, click tabs by link name; assert `aria-current="page"` moved and URL changed (`preview_wait_for` url).
- Theme: click "Use dark mode" (mode tile) → `preview_evaluate` reads `document.documentElement` class/attrs; reload and assert the choice persisted (localStorage `t3code:theme*`).
- Theme editor: "Create theme" → dialog role with aria-label "Create theme"; type "Theme name", click "Create theme"; assert new card + toast "… added"/active; clean up via "Remove <name>" → confirm "Remove theme". Cancel path: "Close the theme editor".
- Add theme: paste JSON into "Theme JSON", "Add theme"; bad JSON shows an inline error (default "That theme file is invalid.") and keeps the dialog; duplicates show "Already installed" (Update existing / Keep both / Back).
- Pets: toggle "Pets enabled", assert overlay button "Move <name> pet" appears/disappears; reload to confirm persistence (IndexedDB). Bundled Romeo has no Remove button.
- MCP: open "Add server" → dialog "Add MCP server to <harness>"; assert "Add server" stays disabled until Name + Command (stdio) or URL (HTTP); press Cancel. Empty state: "No MCP servers configured".
- Skills/Plugins/Extensions: assert sections render or "No <kind> configured"; failure shows "Could not read <category>".
- `preview_resize` to a phone preset: the tab strip scrolls horizontally; assert all six links remain reachable.

## Gotchas

- MCP, Connectors, Skills/Plugins/Extensions write REAL harness config files on the active environment (including SSH remotes). Never click "Add server", "Add to <harness>", "Connect" or enable switches with real credentials as a test side effect; if you must toggle, toggle back and verify the badge.
- "Keep P3 connected" switch and "Reconnect now" rewrite a `p3` token entry in every harness config; leave its value as found.
- Connector "Add to" for `p3-agent-token` entries mints a real agent token; user-token entries open a password dialog.
- Phi changes apply only to new or reloaded Phi sessions; Claude status read can take a minute, so "Connect" may lag.
- Toggle results are optimistic from the mutation result until the query refreshes; hit "Refresh" before asserting.
- MCP wizard shows "T3 Connect is not available in this build." without cloud public config, or "Connect to an environment first."
- Dev builds lock Accent to blueprint blue ("Dev build uses the blueprint theme").
- Revert theme/mode/pet changes you made; delete test themes and installed test pets.
