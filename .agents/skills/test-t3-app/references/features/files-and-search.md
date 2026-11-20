# Files and search

Right-panel file browser and previewer for the project workspace, plus the quick file picker and project content search (`FileBrowserPanel.tsx`, `FilePreviewPanel.tsx`, `ProjectContentSearchDialog.tsx`).

## What exists

- explorer: "File explorer" pane (tree aria-label "<project> files"), "Search files" filter, "Refresh workspace files", "Expand all folders"/"Collapse all folders", "Resize file explorer" handle; row context menu adds "Copy mention" and "Add to chat"; rows can be dragged into the composer as mentions.
- breadcrumbs: "File path" nav with "Browse <folder>" crumbs; empty/missing states ("This folder is empty.", "This folder is no longer available.", "Retry loading folder").
- preview-toolbar: "Enable/Disable word wrap", "Open file in preview browser", "Show/Hide file explorer", and a rendered/source toggle: "Show rendered markdown"/"Show markdown source", "Show rendered diagram"/"Show Mermaid source", "Show table"/"Show source", "Show rendered page"/"Show HTML source".
- viewers: markdown (task-list checkboxes write back to the file), Mermaid, delimited tables (CSV/TSV, virtualized), notebooks, PDF, Office documents, images, audio, fonts, large text (virtualized, worker), binary fallback with "Copy contents" and "Save file" (download).
- edit: text files open in an editor (focusing the sr-only "File contents" proxy moves focus into it); edits auto-save (500 ms debounce); a read-only connection shows "Read-only connection. Unsaved edits are kept until write access returns."
- errors: "Could not read file" / "Try again.", "This connection cannot read host files.", binary/outside-workspace messages.
- file-picker: `ProjectFilePicker` dialog "File picker", placeholder "Search files…", states "Indexing workspace files…", "Searching workspace files…", "No matching files.", "No files found."; picking opens the file in the right panel.
- content-search: "Search project contents" dialog (placeholder "Search project contents…"), toggles "Match case", "Match whole word", "Use regular expression", "Invalid regular expression", empty states "Type to search across your project." / "No results found."; a result opens the file at that line.

## How a user reaches it

- `mod+p` file picker, `mod+shift+f` project content search (both not in terminal).
- Right panel new-tab menu (`mod+t` when the right panel is open): "Files" (F).

## Drive it with the Browser panel

- Open a thread in a project with mixed files (md, csv, png, pdf, ipynb). Press `Control+p`, type a name, `preview_wait_for` the row, press Enter; assert the file path crumb (`[data-current-file-crumb]`) and content.
- Toggle "Show markdown source"; reload; assert the mode persisted (localStorage `t3code.renderMarkdown`). Same for explorer open (`t3code.fileExplorerOpen`) and tables (`t3code.renderTable`).
- Content search: `Control+Shift+f`, type a known string, assert results with line numbers, press Enter, assert the file opens and the line is revealed. Try an invalid regex with "Use regular expression" on.
- Empty/cancel: type gibberish → "No matching files." / "No results found."; Escape closes without opening anything.
- Edit: click into the editor of a scratch file, type with `preview_act` press/type, wait >500 ms, reload, assert the edit persisted; then revert it.
- Phone: `preview_resize` to a phone preset; check explorer and preview still fit.

## Gotchas

- Trees, large text and tables are virtualized: scroll or filter before asserting off-screen rows.
- Editing and markdown checkbox clicks write real files with no confirm; only edit scratch files and revert them.
- PDF, Office, images and large text decode in workers; wait for "Loading file" to clear before asserting.
- Remote or read-only environments block reads/writes; the picker and search need file access ("Checking file access…").
- "Add to chat" needs an open chat for that project ("Unable to add to chat").
