# Browser panel

The in-app Browser surface in the right panel (`components/preview/PreviewView.tsx`): URL bar, discovered local servers, recents, find, zoom, annotate, floating mini player.

## What exists

- chrome-row: "Back", "Forward", "Refresh"/"Stop", URL field "Search or enter URL", "Open in system browser", "Annotate preview", "Capture screenshot" (Shift-click records), "Float preview over chat"; profile badge when not default.
- empty-state: "No preview yet" when nothing is known; else "Recently used" (up to 8, each with "Remove <label>") and "Local servers" cards (process name or "Listening", `host:port`) from `useDiscoveredLocalServers`.
- more-menu ("Preview menu"): "Find on page", "Hard reload", "Open DevTools", "Open separate preview window", "Show device toolbar", "Appearance" (System/Light/Dark), Zoom ("Zoom out", "Zoom in", "Reset zoom", %), "Clear cookies", "Clear cache", and a move item ("Open in <env>'s browser" / "Open on this computer") when both runtimes exist.
- find-bar: "Find in page" field, "Previous match", "Next match", "Close find"; Enter/Escape.
- unreachable: error page with host and friendly reason, "Try:" tips, "Details"/"Hide details" toggle; downloads show a file card instead.
- zoom-indicator: brief % overlay after zoom; agent-cursor: pointer overlay that follows agent clicks.
- mini-player: floating "Floating browser preview" (`data-preview-mini-player`) with "Open preview in right panel", "Close floating preview", "Pop preview into separate window".
- server dialogs: page alerts/prompts show as a "Browser dialog" with a "Dialog response" field.

## How a user reaches it

- "Add panel surface" (+) or the "Open a surface" launcher, Browser (`B`); `mod+shift+j` toggles it.
- With the page focused: `mod+r` refresh, `mod+l` focus URL, `mod+=`/`mod+-`/`mod+0` zoom, `mod+f` find.
- Terminal links and `preview_open` from agents open tabs here too.

## Drive it with the Browser panel

- Meta point: this is the panel the `preview_*` tools drive. You test the inner dev app shown inside the outer app's Browser tab, so the inner Browser is a nested browser; keep the outer tab for driving and never close it.
- Inner app is the web build (no `desktopBridge`), so its Browser tabs use the server runtime: the page draws on a canvas ("Browser page", `[data-server-browser-surface]`), so check page content with `preview_snapshot` `includeImage: true`.
- Open: click "Add panel surface", Browser; assert "No preview yet" or the recents/servers lists.
- Navigate: type a URL in "Search or enter URL", press Enter; assert the URL field value and the tab title; Refresh and Back/Forward round trip.
- Error path: enter a dead `http://localhost:<unused port>`; assert the unreachable page and toggle "Details". An address that cannot be normalized toasts "Could not open this address" (plain words become a search).
- Local servers: the dev server's own ports should appear as cards; click one and assert it loads.
- Recents: remove one with "Remove <label>", reload the app, assert it stays gone.
- Zoom: use the "Preview menu" zoom buttons and read the % label; Appearance radio changes the page color scheme.
- Mini player: click "Float preview over chat", assert `[data-preview-mini-player]`, then "Open preview in right panel".

## Gotchas

- Desktop (Electron, `window.desktopBridge.preview`) only: Annotate, Capture screenshot, Find on page, DevTools, separate window, zoom indicator, agent cursor. In the web build they are hidden or "Find on page isn't available for this page".
- If the environment lacks the `serverBrowser` capability and there is no desktop bridge, Browser is disabled ("Only available in the desktop app."; `mod+shift+j` toasts "Preview is desktop-only").
- Driving the inner Browser via agent tools of the inner app is not possible from here; agent cursor and agent-opened tabs need a real agent turn (cheapest model) that calls `preview_*`, and the cursor is desktop-only anyway.
- Snapshots of the outer tab cannot see inside the inner canvas; never assert page text from the aria tree.
- Clear cookies/cache hits the shared profile; avoid on profiles you did not create.
