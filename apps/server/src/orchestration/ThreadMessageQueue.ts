import type { MessageQueue, OrchestrationCommand, QueuedMessage } from "@t3tools/contracts";

export const emptyMessageQueue = (): MessageQueue => ({ revision: 0, paused: false, entries: [] });

type Update = Extract<OrchestrationCommand, { type: "thread.message-queue.update" }>;
type Advance = Extract<OrchestrationCommand, { type: "thread.message-queue.advance" }>;

const editable = (entry: QueuedMessage) => entry.status === "queued" || entry.status === "failed";
// Exowatt: an empty queue is never paused. `paused` is only visible — and only
// resettable — through the queue panel, which renders nothing once the last
// entry leaves. A dispatch in "interrupt" mode ("Stop and send") pauses the
// queue implicitly, so interrupting the one queued message left the thread with
// a hidden, permanently paused queue: every later message was accepted, shown
// as queued, and never dispatched again. Clearing the flag as the queue drains
// keeps the deliberate pauses (a stop or a failed delivery with entries still
// waiting, both of which the panel shows with a Resume button) untouched.
const changed = (queue: MessageQueue, patch: Partial<MessageQueue>): MessageQueue => {
  const next = { ...queue, ...patch, revision: queue.revision + 1 };
  return next.paused && next.entries.length === 0 ? { ...next, paused: false } : next;
};

export function updateMessageQueue(queue: MessageQueue, command: Update): MessageQueue {
  if (command.expectedRevision !== queue.revision) {
    throw new Error("The queue changed on another device. Try again with the current queue.");
  }
  const update = command.update;
  if (update.action === "pause") return changed(queue, { paused: update.paused });
  if (update.action === "reorder") {
    const ids = update.messageIds;
    if (
      ids.length !== queue.entries.length ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !queue.entries.some((entry) => entry.id === id))
    ) {
      throw new Error("Reordering must include every queued message exactly once.");
    }
    const entries = ids.map((id) => queue.entries.find((entry) => entry.id === id)!);
    if (entries.some((entry, index) => !editable(entry) && queue.entries[index]?.id !== entry.id)) {
      throw new Error("A message already being sent cannot be moved.");
    }
    return changed(queue, { entries });
  }
  const entry = queue.entries.find((entry) => entry.id === update.messageId);
  if (!entry || !editable(entry)) throw new Error("This message has already been dispatched.");
  if (update.action === "remove") {
    return changed(queue, { entries: queue.entries.filter((item) => item.id !== entry.id) });
  }
  if (update.action === "edit" && !update.text.trim() && entry.attachments.length === 0) {
    throw new Error("A message needs text or an attachment.");
  }
  const next: QueuedMessage =
    update.action === "edit"
      ? { ...entry, text: update.text }
      : { ...entry, deliveryMode: update.deliveryMode, status: "queued", error: undefined };
  return changed(queue, {
    entries: queue.entries.map((item) => (item.id === entry.id ? next : item)),
    ...(update.action === "send" && update.deliveryMode === "after-turn" ? { paused: false } : {}),
  });
}

export function advanceMessageQueue(
  queue: MessageQueue,
  command: Advance,
  busy: boolean,
): {
  queue: MessageQueue;
  dispatch?: QueuedMessage;
} {
  if (command.action === "recover") {
    const uncertainEntry = (entry: QueuedMessage) =>
      (command.messageId === undefined || command.messageId === entry.id) &&
      (entry.status === "sending" || entry.status === "waiting");
    const uncertain = queue.entries.some(uncertainEntry);
    if (!uncertain) return { queue };
    return {
      queue: changed(queue, {
        paused: true,
        entries: queue.entries.map((entry) =>
          uncertainEntry(entry)
            ? {
                ...entry,
                status: "failed",
                error:
                  "Delivery was interrupted by a server restart. Check the conversation before retrying.",
              }
            : entry,
        ),
      }),
    };
  }
  if (command.action === "dispatch") {
    // Only one handoff at a time. Provider consumption can take longer than acceptance.
    const interrupt = queue.entries.find(
      (entry) => entry.status === "queued" && entry.deliveryMode === "interrupt",
    );
    if (
      !interrupt &&
      queue.entries.some((entry) => entry.status === "sending" || entry.status === "waiting")
    )
      return { queue };
    const entry =
      interrupt ??
      queue.entries.find(
        (entry) => entry.status === "queued" && entry.deliveryMode !== "after-turn",
      ) ??
      (!busy && !queue.paused && queue.entries[0]?.status === "queued"
        ? queue.entries[0]
        : undefined);
    if (!entry) return { queue };
    return {
      queue: changed(queue, {
        paused: entry.deliveryMode === "interrupt" ? true : queue.paused,
        entries: queue.entries.map((item) =>
          item.id === entry.id
            ? { ...item, status: "sending" }
            : interrupt && (item.status === "sending" || item.status === "waiting")
              ? {
                  ...item,
                  status: "failed",
                  error:
                    "Stopped before delivery was confirmed. Check the conversation before retrying.",
                }
              : item,
        ),
      }),
      dispatch: entry,
    };
  }
  const entry = queue.entries.find((entry) => entry.id === command.messageId);
  if (!entry || editable(entry)) return { queue };
  if (command.action === "consumed") {
    return {
      queue: changed(queue, { entries: queue.entries.filter((item) => item.id !== entry.id) }),
    };
  }
  return {
    queue: changed(queue, {
      ...(command.action === "failed" ? { paused: true } : {}),
      entries: queue.entries.map((item) =>
        item.id !== entry.id
          ? item
          : {
              ...item,
              status: command.action === "accepted" ? "waiting" : "failed",
              ...(command.error ? { error: command.error } : {}),
            },
      ),
    }),
  };
}
