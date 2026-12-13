# Child tasks (delegated tasks and subagents)

Child threads started by an agent: orchestrator `delegate_task` children ("Delegated task") and provider-native subagents ("Subagent"), shown under the parent in the sidebar and transcript.

## What exists

- sidebar-chip: parent row chip "+N" with aria-label "Show|Hide N subagent(s)[, N need(s) you | , N running]" (`data-testid="exowatt-sidebar-subagent-chip"`).
- sidebar-children: nested list `exowatt-sidebar-subagent-list`; rows `exowatt-sidebar-subagent-row` labelled "Delegated task: <title>, <status>" or "Subagent: …"; status "Approval", "Input", "Plan ready", "Working", "Failed", "Limited", else a relative time (`ExowattSidebarChildThreads.tsx`).
- relationship-chip: "via <parent>" link "Open origin thread: <title>" (`[data-exowatt-relationship-chip]`); plain "via <id>" text when the origin is gone.
- disclosure: expand state per parent is saved in localStorage `t3code:sidebar:exowatt-subagent-disclosure:v1`; default follows the switch "Nest dispatched threads under their origin" in Settings › Customize (`/settings/customize`).
- parent-transcript: work rows "Open chat" (thread created) and "Open subagent" (child notification) jump to the child.
- background-work: status item at the end of the parent timeline "Running · <task>" / "Waiting" with "Details" (dialog "Background work", "Open thread"), "Open", "Stop" ("Stopping...").
- child-approvals: child approvals surface above the parent composer, section "Approval from <title>", "Approval needed from <title>", same Approve/Decline buttons; "Provider process is gone…" when not live (`ChildThreadApprovals.tsx`).
- child-view: inside a child, header "Open parent thread: <title>" and a bar button "Open parent".
- native-subagents: provider-native children open dialog "Subagent work" (prompt, steps, "No transcript yet.").
- related-threads: thread details panel (`mod+shift+b`) list "Related threads" with hover button "Stop subagent <title>".
- announcer: screen-reader live region speaks status changes of other threads; children surface on their parent (`BackgroundThreadAnnouncer.tsx`).

## How a user reaches it

A parent thread whose agent called `delegate_task` (or used a native subagent). Children appear nested under the parent row in the sidebar; click a row to open `/$environmentId/$childThreadId`.

## Drive it with the Browser panel

- Produce children: Replay scenarios (`showcase`, `approval`, `question`, `todo-list`, `multi-turn`, `command-output`) contain no delegation. Use a cheap real model (Haiku/Luna) and ask it to call `delegate_task` with a tiny task; a supervised `runtimeMode` makes the child ask for approval.
- Sidebar: `preview_snapshot`, click "Show 1 subagent", assert `exowatt-sidebar-subagent-row` text and status; click it, assert the route and `aria-current="page"`.
- Persistence: collapse with "Hide …", reload, assert it stays collapsed.
- Origin: in the child, click "Open origin thread: …" or "Open parent"; assert the parent route.
- Approval: with a pending child approval, assert "Approval from <title>" above the parent composer, click "Approve", assert the section disappears and the child row loses "Approval".
- Background: while the child runs, open "Details" > "Open thread"; on a rerun use "Stop" and assert the Running item clears.

## Gotchas

- Delegation needs a real provider plus the orchestrator MCP tools; it costs tokens and is not free like Replay.
- Child status is live; snapshot after `preview_wait_for` on the status text, not right after sending.
- The "+N" chip and rows swallow pointer events; clicking the parent row text does not toggle them.
- "Stop subagent" is hover-only on desktop (always visible on touch); hover the row first.
- Cancel or archive every child you start; `isolation:'worktree'` children also leave worktrees to remove.
