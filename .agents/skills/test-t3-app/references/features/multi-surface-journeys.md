# Multi-surface journeys

Flows that cross several areas. Read the linked feature files for labels and selectors first, then run the journey. The baseline in [README.md](README.md) applies.

## Thread isolation

- Start Replay "Showcase" in thread A. While A streams, open thread B from the sidebar and send there (Replay "Multi turn" or any scenario).
- Switch back to A. A keeps streaming, B is unaffected, and each keeps its own composer draft and scroll position.
- Assert with `data-message-role` / `data-message-id` rows ([transcript.md](transcript.md)) and the sidebar status text ([sidebar.md](sidebar.md)).

## Draft to thread to reload

- `mod+n` opens a draft ([composer.md](composer.md)). Type, attach an image, switch away and back: text and chip return.
- Send. Assert the sidebar row appears with `aria-current="page"`, the route moves to `/$environmentId/$threadId`, and the reply renders.
- Reload. Row, title, transcript and right-panel tabs ([right-panel-and-terminal.md](right-panel-and-terminal.md)) all come back.

## Context into the composer

- File: `mod+p` → open a file ([files-and-search.md](files-and-search.md)) → explorer row "Add to chat" → mention chip in the composer.
- Diff: comment on a diff line ([diffs-and-git.md](diffs-and-git.md)) → the comment lands in the composer draft.
- Transcript: select assistant text → "Cite" → citation chip. Send once and assert all chips reach the user message.

## Settings round trips

- Palette "Change appearance" → "Dark" ([command-palette.md](command-palette.md)); `/settings/customize` shows the same mode ([customize.md](customize.md)); reload keeps it. Switch back.
- Edit a keybinding in Settings ([settings.md](settings.md)), use the new chord from the chat, then "Reset to default".

## Shortcut sweep

Run each default chord from a chat with the composer unfocused, then confirm the open thread and its draft survived:
`mod+k` palette, `mod+b` sidebar, `mod+alt+b` right panel, `mod+t` new surface, `mod+shift+t` reopen, `mod+j` terminal, `mod+d` diff, `mod+shift+j` Browser, `mod+p` files, `mod+shift+f` content search, `mod+,` settings, `mod+u` usage, `mod+f` find in thread, `mod+shift+b` thread details.
In a browser tab some chords belong to the browser; report which ones never reached the app.

## Phone pass

`preview_resize` to a phone preset and repeat the core path: the sidebar becomes a sheet, the right panel becomes the "Workspace panel" sheet, the composer collapses, and the settings nav becomes an icon rail. Restore with `preview_resize` `mode: "fill"`.

## Drag and drop gaps

Sidebar row reorder, palette thread → composer, explorer row → composer, and OS folder → sidebar (desktop only) use pointer or native drag. Try `preview_act` drag; if nothing moves, name the exact source and target as untested. Do not count another entry point as drag coverage.
