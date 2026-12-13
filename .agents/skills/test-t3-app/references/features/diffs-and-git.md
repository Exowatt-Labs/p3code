# Diffs and git

Right-panel diff review (`DiffPanel.tsx`) plus the thread's branch, workspace and git actions (`GitActionsControl.tsx`, `BranchToolbar*.tsx`).

## What exists

- diff-scope: "Diff scope: …" menu with "Changes", "Uncommitted", "Latest turn", "Turn" submenu (Turn N) and "Commits" submenu (branch commits, sha links).
- diff-toolbar: "Refresh diff", "Expand all files"/"Collapse all files", "Diff layout" toggle ("Stacked diff view"/"Split diff view"), line wrapping, "Hide whitespace changes", "Hide test files" (only when test files exist), "Show file tree"/"Hide file tree".
- diff-file-tree: "Files" header with count, "Expand all folders"/"Collapse all folders"; tree aria-label is "<section> files" (e.g. "Changes files", "Turn 2 files").
- diff-comments: click a line-number gutter / select lines to open a draft ("Comment on lines …" textarea, Cancel, ⌘/Ctrl Enter to send); saved comments go to the composer draft as review comments; hover "Delete comment".
- copy-path: "Copy file path" button on file headers.
- git-actions: "Git actions" group in the thread details panel: quick action ("Commit", "Commit & push", "Commit, push & PR", "Push & create PR", "Pull", "Sync ref", "Publish repository"), "Git action options" menu (Commit / Push / Create PR / "Publish repository..."), "Changes" row opens the diff.
- commit-dialog: "Commit changes" with Branch, "Default branch" warning, Files (toggle exclude), "Commit message (optional)" (placeholder "Leave empty to auto-generate"), Cancel / "Commit on new branch" / commit.
- default-branch-guard: "Commit & push to default ref?" / "Push to default ref?" dialog with Abort / Continue / feature-branch option.
- branch-picker: "Branch: <name>" combobox, "Search refs...", "No refs found.", "Create new ref \"…\"", "Checkout pull request" for a PR reference (GitLab says MR), "Start worktree from remote" toggle, "Copy branch name" context menu.
- workspace: "Workspace" menu ("Current checkout", "New worktree", "Previous worktree"), "Run on" environment menu ("This device", "Auto balance", "Add to another machine").
- project-scripts: "Project scripts" / "Project actions" menu, "Run <name>", "Add project action…", "Edit <name>".
- settings (brief): `/settings/diffs` ("Diff colors", "Diff layout", "Hide whitespace changes by default", "Default diff file state"); `/settings/worktrees` ("Start new worktrees from remote by default"); `/settings/source-control` ("Source control providers", "Rescan server environment"). `WorktreeBaseBranchPicker` is only used by scheduled-task settings.

## How a user reaches it

- Diff: `mod+d` (`diff.toggle`, not in terminal) or the "Changes" row in thread details.
- Thread details: "Toggle thread details panel" button in the chat header, or `mod+shift+b`.
- Composer: `mod+shift+g` opens the branch picker, `mod+shift+x` workspace, `mod+shift+h` run-on host.

## Drive it with the Browser panel

- Use a thread in a git project; Replay `showcase` makes turn diffs without a paid model.
- `preview_act` press `Control+d`, `preview_wait_for` text "Diff scope", then `preview_snapshot`.
- Switch scope via the "Diff scope: …" menu; assert the header label and empty states ("No completed turns yet.", "No net changes in this selection.", "Turn diffs are unavailable because this project is not a git repository.").
- Toggle "Split diff view", reload, assert it stays (stored as client setting `diffLayout`).
- "Hide test files": assert tooltip "Show N hidden test files" and test files gone; persists via localStorage `t3code.diffHideTestFiles`.
- Comments: click a gutter line, type in "Comment on lines …", press `Control+Enter`; assert the saved `[data-diff-comment-annotation]` row (it is stored in the thread's composer draft); also test Escape/Cancel.
- Git: open thread details, click "Git action options", assert items and disabled states; open "Commit" and Cancel. Assert the dialog closes with nothing committed.

## Gotchas

- Diff file rows are virtualized and lazily loaded ("Loading diff…" status); scroll before asserting a file.
- "Delete comment" and file-header controls are hover-only on desktop (always visible on small screens).
- Header layout differs in sheet/embedded modes; Electron header is a drag region (`isElectron`).
- Commit/Push/PR run real git and real remotes: only use a throwaway repo; never push or create PRs on a real remote as a test side effect.
- Push/PR need a remote and source-control auth; without a remote only "Commit" shows.
- Reset any worktree you create and flip settings you toggled back.
