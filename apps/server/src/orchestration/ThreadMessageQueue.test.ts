import { describe, expect, it } from "vite-plus/test";
import {
  CommandId,
  MessageId,
  ThreadId,
  type MessageQueue,
  type OrchestrationCommand,
  type QueuedMessage,
} from "@t3tools/contracts";
import {
  advanceMessageQueue,
  emptyMessageQueue,
  updateMessageQueue,
} from "./ThreadMessageQueue.ts";
const entry = (id: string, mode: QueuedMessage["deliveryMode"] = "after-turn"): QueuedMessage => ({
  id: MessageId.make(id),
  text: id,
  attachments: [],
  runtimeMode: "approval-required",
  interactionMode: "default",
  createdAt: "2026-09-09T00:00:00.000Z",
  deliveryMode: mode,
  status: "queued",
});
const queue = (...entries: QueuedMessage[]): MessageQueue => ({ ...emptyMessageQueue(), entries });
const advance = (
  action: Extract<OrchestrationCommand, { type: "thread.message-queue.advance" }>["action"],
  messageId?: string,
) => ({
  type: "thread.message-queue.advance" as const,
  commandId: CommandId.make("advance"),
  threadId: ThreadId.make("thread"),
  action,
  ...(messageId ? { messageId: MessageId.make(messageId) } : {}),
});
const update = (
  q: MessageQueue,
  value: Extract<OrchestrationCommand, { type: "thread.message-queue.update" }>["update"],
  revision = q.revision,
) =>
  updateMessageQueue(q, {
    type: "thread.message-queue.update",
    commandId: CommandId.make("update"),
    threadId: ThreadId.make("thread"),
    expectedRevision: revision,
    update: value,
  });
describe("message queue", () => {
  it("holds follow-ups until idle and dispatches one at a time in the edited order", () => {
    let q = queue(entry("a"), entry("b"));
    expect(advanceMessageQueue(q, advance("dispatch"), true).dispatch).toBeUndefined();
    q = update(q, { action: "edit", messageId: MessageId.make("b"), text: "edited" });
    q = update(q, { action: "reorder", messageIds: [MessageId.make("b"), MessageId.make("a")] });
    const first = advanceMessageQueue(q, advance("dispatch"), false);
    expect(first.dispatch?.text).toBe("edited");
    expect(advanceMessageQueue(first.queue, advance("dispatch"), false).dispatch).toBeUndefined();
    q = advanceMessageQueue(first.queue, advance("accepted", "b"), true).queue;
    expect(q.entries[0]?.status).toBe("waiting");
    expect(advanceMessageQueue(q, advance("dispatch"), false).dispatch).toBeUndefined();
    q = advanceMessageQueue(q, advance("consumed", "b"), true).queue;
    expect(advanceMessageQueue(q, advance("dispatch"), true).dispatch).toBeUndefined();
    expect(advanceMessageQueue(q, advance("dispatch"), false).dispatch?.id).toBe("a");
  });
  it("permits explicit steering while busy or paused without releasing deferred messages", () => {
    let q = update(queue(entry("a"), entry("b")), { action: "pause", paused: true });
    q = update(q, { action: "send", messageId: MessageId.make("b"), deliveryMode: "steer" });
    const sent = advanceMessageQueue(q, advance("dispatch"), true);
    expect(sent.dispatch?.id).toBe("b");
    q = advanceMessageQueue(sent.queue, advance("consumed", "b"), true).queue;
    expect(q.paused).toBe(true);
    expect(advanceMessageQueue(q, advance("dispatch"), false).dispatch).toBeUndefined();
  });
  it("pauses the remaining queue when interrupting", () => {
    const result = advanceMessageQueue(
      queue(entry("a"), entry("b", "interrupt")),
      advance("dispatch"),
      true,
    );
    expect(result.dispatch?.id).toBe("b");
    expect(result.queue.paused).toBe(true);
  });
  it("releases the interrupt pause once the interrupted message leaves the queue", () => {
    // Replays the production sequence on thread 59edf2a2 (2026-09-18): the one
    // queued message was sent with "Stop and send", the provider consumed it,
    // and the queue stayed paused with no entries — so every later message was
    // shown as queued and never dispatched.
    const sent = advanceMessageQueue(queue(entry("a", "interrupt")), advance("dispatch"), true);
    expect(sent.dispatch?.id).toBe("a");
    expect(sent.queue.paused).toBe(true);
    const drained = advanceMessageQueue(sent.queue, advance("consumed", "a"), true).queue;
    expect(drained.entries).toEqual([]);
    expect(drained.paused).toBe(false);
    // A message queued behind the interrupted turn still goes out when it ends.
    const next = { ...drained, revision: drained.revision + 1, entries: [entry("b")] };
    expect(advanceMessageQueue(next, advance("dispatch"), true).dispatch).toBeUndefined();
    expect(advanceMessageQueue(next, advance("dispatch"), false).dispatch?.id).toBe("b");
  });
  it("keeps a deliberate pause while messages are still waiting", () => {
    const q = update(queue(entry("a"), entry("b")), { action: "pause", paused: true });
    expect(q.paused).toBe(true);
    expect(advanceMessageQueue(q, advance("dispatch"), false).dispatch).toBeUndefined();
  });
  it("rejects stale edits, incomplete reorders, and mutations of dispatched messages", () => {
    const q = queue(entry("a"), entry("b"));
    expect(() => update(q, { action: "remove", messageId: MessageId.make("a") }, 9)).toThrow(
      /queue changed/,
    );
    expect(() => update(q, { action: "reorder", messageIds: [MessageId.make("a")] })).toThrow(
      /every queued/,
    );
    const sending = advanceMessageQueue(q, advance("dispatch"), false).queue;
    expect(() =>
      update(sending, { action: "edit", messageId: MessageId.make("a"), text: "late" }),
    ).toThrow(/dispatched/);
    expect(() => update(sending, { action: "remove", messageId: MessageId.make("a") })).toThrow(
      /dispatched/,
    );
    expect(() =>
      update(sending, {
        action: "reorder",
        messageIds: [MessageId.make("b"), MessageId.make("a")],
      }),
    ).toThrow(/cannot be moved/);
  });
  it("keeps unconfirmed deliveries after restart and never automatically replays them", () => {
    const sending = advanceMessageQueue(
      queue(entry("a"), entry("b")),
      advance("dispatch"),
      false,
    ).queue;
    let q = advanceMessageQueue(sending, advance("recover"), false).queue;
    expect(q.entries[0]?.status).toBe("failed");
    expect(q.entries[0]?.text).toBe("a");
    expect(q.paused).toBe(true);
    expect(advanceMessageQueue(q, advance("dispatch"), false).dispatch).toBeUndefined();
    q = update(q, { action: "remove", messageId: MessageId.make("a") });
    q = update(q, { action: "pause", paused: false });
    expect(advanceMessageQueue(q, advance("dispatch"), false).dispatch?.id).toBe("b");
  });
  it("ignores late acceptance and duplicate consumption receipts", () => {
    const sent = advanceMessageQueue(queue(entry("a")), advance("dispatch"), false).queue;
    const q = advanceMessageQueue(sent, advance("consumed", "a"), true).queue;
    expect(advanceMessageQueue(q, advance("accepted", "a"), true).queue).toBe(q);
    expect(advanceMessageQueue(q, advance("consumed", "a"), true).queue).toBe(q);
  });
});
