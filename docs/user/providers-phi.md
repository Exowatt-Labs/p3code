# Phi

Phi is P3 Code's default provider for new threads. P3 launches the `phi` binary in native RPC mode:

```text
phi --mode rpc
```

Install the supported release with:

```bash
npm install --global @earendil-works/pi-coding-agent@0.83.0
```

P3 does not replace Phi's home or session directory. Phi continues to load the user's
`~/.pi/agent` settings, credentials, extensions, skills, prompts, and session history. P3's own
configuration and data remain in their existing locations.

## Supported now

- new persistent sessions and resume from Phi's native session file
- streamed assistant text, thinking, and tool activity
- images and readable local-file attachments
- cancellation and model changes between turns
- Phi's inherited/default model plus its provider-qualified model catalog
- P3 runtime modes, with safe read tools allowed automatically and other tools routed through P3
  approval
- P3 preview/browser tools through a session-scoped extension
- hard failure and process termination on malformed or desynchronized RPC traffic
- Phi's end-of-turn hand-back: when Phi records that it is waiting on your decision, the thread
  shows that question as pending input and the thread is flagged as needing you. Your answer is
  sent to Phi as the next message; sending any other message clears the question. Phi builds
  without this record behave as before.

## Temporary stable-adapter limits

This adapter is intentionally isolated until P3 adopts Orchestration V2. It does not yet provide
provider-side rewind/rollback, Phi-backed title or commit-message generation, session-wide approval
grants, Phi command/prompt discovery in P3, or V2's richer native activity and session-history
representation. Approval-required operations support allow-once or decline; full-access and
auto-accept-edits remain explicit runtime-mode choices.

P3 never silently permits an unrecognized blocking UI request or tool execution outside an active
turn. It stops the Phi process instead.
