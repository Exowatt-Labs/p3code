# Scheduled tasks

Server-side agent tasks that run a prompt on a schedule or webhook, managed in Settings and surfaced on bound threads.

## What exists

- task-list: one group per environment (connection dot + status), rows with title, prompt, schedule line ("Paused" / "Listening" / "Next run …" / "Not scheduled"), last-run badge, last error, bound-thread link (`ScheduledTasksSettings.tsx`).
- row-controls: switch "Enable <title>"; menu "Actions for <title>" → "Edit", "Run now" (webhook tasks: "Deliveries"), "Delete" (confirm "Delete "<title>"? This cannot be undone.").
- editor: dialog "New task" / "Edit task" with "Runs on", "Name", "Project", "Workspace" (new worktree / project checkout / specific checkout + "Base branch" / "Checkout path"), "Prompt", "Model", "Destination" thread mode, "Schedule", "Enabled"; footer "Cancel", "Create task" / "Save task".
- schedule types: toggle group "Schedule type": "At a time" ("Run at" + "Days to run", default 09:00 weekdays), "Once" ("Run on", only if the env supports one-time schedules), "Every interval" ("Run every" minutes, ≥1), "On webhook" (URL, signature, filters, dedupe; policy-gated).
- webhook extras: "Webhook URL" with rotate (confirm "Rotate this webhook URL? …"), "Deliveries" dialog ("Signature verified", Headers, Query, "Done").
- thread-surface: Thread details "Automations" section (`[data-thread-automations-panel]`, `ThreadAutomationsPanel.tsx`) lists tasks bound to that thread: "Pause/Resume <title>", "Run <title> now", "Edit <title>", "Manage scheduled tasks" (gear) → settings page. Hidden when no task is bound.
- run-attribution: queued runs started by a task show "Automation" with "Open automation" (`QueuedRunsControl.tsx`).

## How a user reaches it

- `/settings/scheduled-tasks` (nav "Scheduled tasks", Agents group); header button "New task".
- `?environmentId=<id>&taskId=<id>` opens that task's editor once; missing task shows "Task unavailable".
- List follows the settings scope sentence (Project / Environment scope menus).

## Drive it with the Browser panel

- Create: click "New task"; fill "Name" (e.g. `test-<run-id>`), pick "Project", type "Prompt", pick a `Replay (dev)` model in "Model", choose "Once" with a far-future "Run on" (or "At a time"), turn the "Enabled" switch OFF, click "Create task".
- Assert the dialog closed and a row with that title shows "Paused"; reload and assert it is still there.
- Incomplete form (blank name/prompt) → toast "Scheduled task is incomplete"; interval 0 → "Invalid interval"; dialog stays open. "Cancel" adds nothing.
- Edit: "Actions for <title>" → "Edit", change "Name", "Save task"; assert the row title changed.
- Toggle: only if needed, flip "Enable <title>" and assert "Next run …", then flip back to "Paused" right away.
- Thread surface: give the task a "Destination" thread, open that thread's details, assert "Automations" lists it; "Manage scheduled tasks" lands on `/settings/scheduled-tasks?environmentId=…`.
- Cleanup: "Actions for <title>" → "Delete" → confirm; assert the row is gone (empty state "No scheduled tasks").

## Gotchas

- New tasks default to "Enabled" ON (09:00 weekdays). Always create a disabled or far-future task owned by the test; never leave enabled scheduled tasks behind; delete them in cleanup.
- "Run now" and any enabled schedule start a real agent turn on the chosen provider and model; real providers cost money. Use `Replay (dev)`.
- Tasks live on the server environment, not the browser; they keep running after the tab closes.
- No environment → "No environments available" / "Connect an environment to manage scheduled tasks."; disconnected env → "Environment disconnected".
- "Once", thread "Destination" modes and webhooks depend on env capabilities or managed policy; skip with a reason when absent.
- Failed toggles/runs/deletes toast "Could not update scheduled task"; the row reflects the live query, so re-snapshot before asserting.
