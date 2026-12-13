# Pull requests

Cross-project PR inbox at `/pull-requests` with a detail panel (summary, guide, timeline, code review), plus PRs linked to threads (`PullRequestsPage.tsx`, `PullRequestDetailPanel.tsx`, `ThreadPullRequestsPanel.tsx`).

## What exists

- list: grouped rows (`data-pull-request-key`), "Search pull requests" (placeholder "Search pull requests, or label:bug"), "Load more pull requests", "Check again".
- filters: Involvement ("All"/"Reviewing"/"Authored"), State ("Open"/"Closed"/"Merged"/"All"), sort ("Merge readiness", "Blocked on me", "Recently updated", …), project ("All projects"), server ("All servers"), "Filters" menu (drafts, reviews, checks), "Author" and "Labels" pickers. State lives in the URL search.
- row-speed-actions: per-row "Close", "Merge", "Ready for review", "Reopen".
- detail: tabs nav "Pull request tabs" with "Summary", "Guide", "Timeline", "Code"; "Back to pull requests"; "Checks: …" button opens the checks popover ("No checks reported"); comment/commit count buttons; "Show newest/oldest activity first".
- detail-actions: "Check out" ("In a separate worktree" / "In this repository"), "Resolve conflicts", "Ready for review", merge/auto-merge; "More pull request actions" menu ("Merge now"/"Confirm merge?", "Revert changes"/"Confirm revert?", "Allow edits from maintainers").
- code-tab: "Diff scope: …" ("All commits" or a commit), "Diff options", same layout/wrap/collapse/"Hide test files"/file-tree toggles as the diff panel, per-file "Viewed" tick (local only), line comments with "Add to review" or "Add to agent".
- review-form: "Review summary" textarea, "Review verdict" ("Comment", "Approve", "Request changes"), "Submit review"; comment form "Leave a comment".
- guide-tab: AI review guide: "No review guide yet" → "Write guide", "Writing a review guide", "Try again", "Written before the latest push."
- stack: "Stack N, layer X of Y" menu, "Retry stack refresh".
- thread-links: right-panel "Linked pull requests" ("No linked pull requests", "Link pull request", per-link "Actions for #N": "Watch for changes"/"Stop watching", "Unlink from thread"/"Dismiss from thread").
- link-dialog: "Link pull request" (placeholder "Pull request URL or #42", Cancel / "Link").
- checkout-dialog: "Checkout pull request" (`PullRequestThreadDialog`, placeholder "PR URL, checkout command, or #42", "Local" / "Worktree"), opened from the branch picker's "Checkout pull request" item.
- status-chips: thread PR chip in sidebar/header (`ThreadStatusIndicators`), tooltip "PR #N - <state>: <title>".

## How a user reaches it

- Command palette (`mod+k`): "Open pull requests", "Link pull request to thread".
- Right panel new-tab menu (`mod+t` when the right panel is open): "Pull request" (P), "Linked pull requests" (L).
- Escape on `/pull-requests` goes back (or home). `mod+shift+k` copies the PR number.

## Drive it with the Browser panel

- `preview_navigate` to `/pull-requests?state=open`; `preview_wait_for` "Loading pull requests…" to disappear; snapshot rows.
- Filter: type in "Search pull requests"; assert row count and URL search; clear for "Nothing under these filters" / "No pull requests".
- Click a row; assert "Pull request tabs" and the `selectedUrl` param; reload and assert the same PR stays open.
- Code tab: toggle "Viewed" on a file, switch tab and back, assert it stays ticked.
- Review form, link dialog, merge menu: open, assert labels/disabled states, then Cancel/Escape. Do not submit.
- Link dialog error: type then clear the input, assert "Paste a pull request URL or enter 123 / #123." and "Link" disabled.

## Gotchas

- Needs GitHub/source-control auth on the server; otherwise "Pull requests unavailable" or an error state. Old servers show "Update your P3 Code servers to browse pull requests."
- Never create, merge, close, reopen, revert, comment on, review or mark ready real PRs as a test side effect; use a throwaway repo or read-only paths.
- Merge/revert use inline confirm (second click); a first click only arms it.
- "Write guide" runs the review guide model (paid); it is configured in Settings → Source control.
- Unlink any PR you linked to a test thread; remove worktrees created by "Check out".
- List and detail are remote data: wait for loading ghosts before asserting; counts may change between snapshots.
