# Transcript

The thread view above the composer: header, banners, the message timeline with tool calls, plans, approvals and markdown, plus find, cite and copy.

## What exists

- header: title button "Thread actions for <title>" opens the thread menu ("Rename thread", "Pin thread", "Snooze", "Settle thread", "Find in thread", "Share with guest", "Archive thread", "Copy"…); double-click renames via input "Thread title"; child threads show "Open parent thread: <title>" (`ChatHeader.tsx`).
- banners: `ChatBannerLane` stacks provider status and thread error banners ("Dismiss error").
- timeline: virtualized list (LegendList); rows carry `data-timeline-row-kind`, `data-message-role`, `data-message-id`; old history behind "Load earlier turns".
- tool-calls: grouped work log region "Tool calls" / "Activity"; failed calls labelled "Tool call failed"; created child threads link "Open subagent thread".
- plan: agent todo updates render as quiet work rows "Tasks 0/3 · Read the package manifest" that expand to every step; plan-mode output renders as a plan card with "Plan actions" (copy, save to workspace).
- approval: pending approval row in the timeline, mirrored by the composer approval buttons.
- markdown: `ChatMarkdown.tsx` code blocks ("Code block actions", copy, wrap, "Run in terminal"), tables, math, mermaid, task lists, links.
- message actions: "Copy message", "Fork from this response", "Reply to this response" (assistant, hover-revealed); "Edit from here" (user).
- cite-selection: select assistant text, floating "Cite" button ("Cite selection in composer") inserts a citation chip; "Shorten selection" when too long.
- find: `mod+f` opens "Find in thread" with "Previous match" / "Next match" / "Close find".
- scroll: "Scroll to end" pill `[data-scroll-to-end]` when scrolled up during or after a turn.
- stop: interrupt from the composer "Stop generation"; the turn ends and partial output stays.

## How a user reaches it

Open any thread from the sidebar (`/$environmentId/$threadId`). For a fresh turn press `Ctrl+Alt+Shift+R` (Replay picker) or run `window.t3dev.replay("showcase")`; it creates a thread titled "Replay: showcase" in the current (or first) project, approval-required mode.

## Drive it with the Browser panel

- Start `showcase`; `preview_wait_for` "Read package.json" (tool call), then the approval for "Edit src/math.ts"; `preview_snapshot` the "Tool calls" region.
- After approving, wait for "vp test run" output and the final "Done" heading with `clamp` code.
- Approve via the composer buttons; assert the approval row disappears and later rows render.
- Interrupt: rerun, click "Stop generation" mid-stream; assert no further rows arrive and the send button returns.
- Copy: hover the assistant row (`preview_act` hover), click "Copy message"; the icon flips to a check.
- Cite: `preview_act` drag-select assistant text, click "Cite"; assert a citation chip in the composer.
- Find: press `mod+f`, type a word, assert match navigation with "Next match", then "Close find".
- Scroll: scroll the timeline up, assert "Scroll to end", click it, assert the last row is visible.
- Header: open "Thread actions for …", choose "Rename thread", type, Enter; reload and assert the new title. Thread ID copy lives under "Copy" > "Thread ID".
- Other scenarios: `approval`, `question`, `todo-list`, `multi-turn`, `command-output`.

## Gotchas

- The timeline is virtualized; off-screen rows are not in the DOM or snapshot. Scroll before asserting.
- Assistant message actions are hidden until hover or focus (always visible on touch).
- Streaming text grows in place; wait for the turn to settle before snapshotting final markdown.
- The thread menu is a native menu on desktop (Electron); the web build uses an in-page fallback.
- Replay needs a dev server with at least one project; it fails with "Replay needs a dev server…" otherwise.
- Archive/delete test threads you create; never touch real threads in `~/.t3`.
