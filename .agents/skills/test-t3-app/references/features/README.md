# P3 feature map

Behavior-level map of the P3 Code web and desktop UI. Open the file for the area you changed, drive what it lists, and report what you saw. For a broad change, walk the sweep below from top to bottom.

## Baseline

- A healthy `vp run dev` with the worktree's `.t3` state, paired once in the Browser panel ([SKILL.md](../../SKILL.md)).
- At least one project and a few threads. Use the `Replay (dev)` provider for turns. Use a paid model only when the change needs one, and pick its cheapest model.
- Find targets with `preview_snapshot` and act with `locator='aria-ref=<ref>'`. Prefer aria labels, visible text and `data-*` attributes over classes, and registered chords over coordinates.
- Streaming and live status change under you. Wait on the end state with `preview_wait_for`, then take a fresh snapshot.
- Use `preview_evaluate` to read DOM, URL or storage after the user path ran. Never use it to call handlers instead of the UI.

## Four questions

Every file answers the same four questions, as four H2s:

1. `What exists`: the sub-features, with visible labels.
2. `How a user reaches it`: routes, buttons, menus, default chords.
3. `Drive it with the Browser panel`: steps, what to assert, and the success, cancel, error, empty and persistence paths.
4. `Gotchas`: what lies, what is gated (provider, auth, remote environment, desktop only, device host), and what to clean up.

## Proof

- Cover every entry point, mode and enabled gated variant the change can affect, plus its success, cancel, error, empty and persistence paths.
- Evidence is a snapshot, screenshot or assertion of the end state after the user action. Persistence needs a reload or switch-away round trip.
- When a path is unreachable, name it and its blocker (no provider, no GitHub auth, no remote, web build, no device host), then cover the closest real path.
- Report what you ran and what each step showed.

## Sweep order

1. [pairing-and-onboarding](pairing-and-onboarding.md): pairing, welcome wizard, empty states, agent sign-in, guest links.
2. [sidebar](sidebar.md): thread search, filters, rows, row actions, multi-select, shelves, undo, footer.
3. [command-palette](command-palette.md): actions, thread/project jump, theme, add project.
4. [composer](composer.md): prompt, menus, model and effort, send/steer/queue/stop, approvals, questions, drafts.
5. [transcript](transcript.md): header, timeline, tool calls, plans, markdown, copy, cite, find.
6. [child-tasks](child-tasks.md): delegated tasks and subagents in the sidebar, transcript and composer.
7. [right-panel-and-terminal](right-panel-and-terminal.md): panel tabs, launcher, close/reopen, resize, sheet, terminal drawer.
8. [browser-panel](browser-panel.md): the in-app Browser surface.
9. [files-and-search](files-and-search.md): file explorer, viewers, editing, file picker, content search.
10. [diffs-and-git](diffs-and-git.md): diff panel, diff comments, git actions, branch and workspace pickers.
11. [pull-requests](pull-requests.md): PR inbox, PR detail, review, linked PRs.
12. [device-panel](device-panel.md): simulator and emulator streaming, device settings.
13. [settings](settings.md): settings shell, search, scope, general pages, keybindings, archive.
14. [customize](customize.md): appearance, themes, pets, MCP, skills, plugins, extensions.
15. [providers-and-usage](providers-and-usage.md): provider instances, models, Usage page.
16. [scheduled-tasks](scheduled-tasks.md): scheduled tasks and thread automations.
17. [environments-and-access](environments-and-access.md): environments, sharing and access, secrets, remote machines in chat.
18. [multi-surface-journeys](multi-surface-journeys.md): thread isolation, draft to reload, context into the composer, shortcut sweep, phone pass, drag gaps.

## Keep it true

Fix a feature file in the same PR as the UI change that makes it wrong. Keep entries short, behavior-level and grounded in labels the app really shows.
