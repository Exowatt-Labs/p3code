# Message queue

Clients opt into the durable queue using the environment's `messageQueue` capability. An existing
thread's `thread.turn.start` command with `deliveryMode` creates a queued entry instead of a sent
message. Legacy clients and bootstrap submissions keep the existing direct-send path.

The queue lives in the event stream as `thread.message-queue.updated` and is projected into
`projection_threads.message_queue_json`. Detailed snapshots contain the queue; shell snapshots
carry only `messageQueueCount`. Web, desktop, and mobile subscribe to the same state. Mobile's
local outbox handles offline persistence and uploads before handing the message to this queue.

The decider serializes enqueueing, edit/remove/reorder, and dispatch. Queue mutations carry an
expected revision, so another device or a concurrent dispatch cannot silently overwrite an edit.
A dispatch locks the message, then emits the existing message and turn-start events atomically.
Queued content remains separate from the visible transcript until delivery completes.

`after-turn` waits for an idle session with no pending turn start or blocking request. `steer`
selects a message for the provider's existing mid-turn input path. `interrupt` orders an interrupt
before that message and pauses the rest. Stop, archive, and manual settlement also pause the queue.
Only one provider handoff is unconfirmed at a time; an explicit interrupt can supersede it.

Phi prompt RPC acceptance is distinct from consumption. The adapter uses acknowledged `prompt`
requests, adding `streamingBehavior: steer` when busy. It correlates the submitted text with the
next matching native user `message_start` and emits `input.consumed` with P3's message ID. Native
queue clearing does not prove consumption. Because Phi does not return P3 IDs in those events,
transformed inputs that cannot be matched remain unconfirmed and become failed when Phi settles.
The acknowledgement is evidence of context delivery, not evidence the model obeyed the message.

The other adapters retain their current send/steer behavior; successful `sendTurn` completes their
handoff. They do not claim a Phi-style native consumption receipt. Phi handoff is awaited within
the thread worker because its RPC acknowledgement is immediate; adapters whose calls span an
entire generation retain their asynchronous execution.

Failed or unconfirmed handoffs keep their content and pause the queue. Startup recovery marks
previously sending/waiting entries uncertain without replaying them. A user can review, retry,
edit, or remove them. Queue acknowledgement races and duplicate enqueue IDs are accepted no-ops
with durable command receipts, avoiding duplicate events and provider sends.
