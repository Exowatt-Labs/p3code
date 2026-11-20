# Composer

The prompt box under every thread and draft: write, attach, pick model/effort, send, steer, queue, stop, answer approvals and questions.

## What exists

- prompt-editor: Tiptap editor `[data-testid="composer-editor"]`, placeholder "Ask anything. @ files, $ skills, / commands".
- trigger-menus: `/` commands, `@` files/folders, `#` pull requests, `$` skills; listbox labels "Commands", "Files and folders", "Pull requests", "Skills".
- send-stop: send button aria-label "Submit message" / "Steer message" / "Queue message" / "Compact and send" / "Resume thread"; stop button "Stop generation" (then "Stopping").
- follow-ups: while a turn runs, Enter steers by default; Ctrl/Cmd-click or `mod+enter` does the other action (Settings > Chat > "Follow-ups").
- queued-messages: queue list with "Queued message N", "Edit queued message", "Remove queued message"; `alt+arrowup` edits, `mod+shift+enter` steers the queued one (`QueuedRunsControl.tsx`).
- model-effort: model picker trigger `[data-chat-provider-model-picker]` (`mod+shift+m`), effort (`mod+shift+e`), permissions "Permissions: <mode>" (`mod+shift+a`).
- attachments: "Attach files" button, paste or drop images/files; chips with "Remove <name>", "Retry upload for <name>", "Preview <name>"; mention chips `[data-composer-mention-chip]`.
- approvals: pending approval row "Approve" / "Decline" / "Cancel" plus "More approval options" > "Always allow this session".
- user-input-panel: agent questions above the prompt; "Previous question", "Next question", "Submit answer(s)", "Dismiss question without answering".
- prompt-length: over 120,000 chars shows `role="alert"` `[data-chat-composer-validation="prompt-length"]` "Prompt is N characters over …"; no send.
- voice: "Start voice input" (`mod+shift+d`), "Cancel voice input", "Finish voice input", live ghost text "Live transcription"; only when speech input is available.
- stash: `mod+s` stashes the draft; badge "Stashed prompts: N", menu "Restore stashed prompt: …", "Delete stashed prompt".
- compact-before-send: toggle "Compact N tokens of history before sending" (Keep/Compact) when history is large.
- narrow-layout: "More composer controls" overflow menu; phone collapse `[data-chat-composer-mobile-collapsed="true"]` with "Expand composer".

## How a user reaches it

Any thread (`/$environmentId/$threadId`) or new draft (`/draft/$draftId`, `mod+n`). `/new?prompt=&repo=&provider=&model=` opens a prefilled draft ("Could not open the link" on bad params).

## Drive it with the Browser panel

- Pick `Replay (dev)` > "Showcase" in the model picker, `preview_act` type in `composer-editor`, press Enter; `preview_wait_for` the reply text.
- Stop: click "Stop generation" mid-stream; assert it becomes "Stopping" then the send button returns.
- Approval: `showcase` or `approval` raises one; click "Approve" (rerun for "Decline"); assert the row clears and the turn continues.
- Question: Replay scenario `question` opens the user-input panel; answer, submit, assert it closes; rerun and dismiss.
- Menus: type `/`, `@`, `$`; `preview_snapshot` the listbox by label, arrow + Enter, assert the chip; Escape closes.
- Steer vs queue: send while `showcase` streams; assert label "Steer message" vs "Queue message" and the queue list.
- Draft persistence: type text, attach an image, reload or switch threads and back; text and chip return (localStorage `t3code:composer-drafts:v1`).
- Length error: paste a >120,000-char prompt and press Enter; assert the alert and that no message was sent.
- Narrow: `preview_resize` phone; assert "More composer controls" and the collapsed composer.

## Gotchas

- Send is disabled with no content or when "Environment disconnected"; the label carries the reason, read aria-label not the icon.
- Messages render optimistically before the server confirms; wait for the assistant reply before asserting persistence.
- Images that cannot be stored show "Draft attachment may not persist"; that is not a bug.
- Voice needs mic + speech setup; skip with reason when "Start voice input" is absent.
- Stashed and queued prompts persist; delete them after testing.
