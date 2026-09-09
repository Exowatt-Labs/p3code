import { useState } from "react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  GripVertical,
  Pause,
  Pencil,
  Play,
  Send,
  Square,
  X,
} from "lucide-react";
import type { ClientOrchestrationCommand, MessageQueue, QueuedMessage } from "@t3tools/contracts";
import { Button } from "../ui/button";

type Update = Extract<
  ClientOrchestrationCommand,
  { type: "thread.message-queue.update" }
>["update"];
interface Props {
  queue: MessageQueue;
  providerLabel: string;
  disabled?: boolean;
  onUpdate: (update: Update) => Promise<boolean>;
}

function QueueRow({
  entry,
  index,
  entries,
  disabled,
  providerLabel,
  onUpdate,
}: {
  entry: QueuedMessage;
  index: number;
  entries: MessageQueue["entries"];
  disabled: boolean;
  providerLabel: string;
  onUpdate: Props["onUpdate"];
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(entry.text);
  const editable = entry.status === "queued" || entry.status === "failed";
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({
    id: entry.id,
    disabled: disabled || !editable || editing,
  });
  const update = (value: Update) => {
    void onUpdate(value);
  };
  const move = (offset: number) =>
    update({
      action: "reorder",
      messageIds: arrayMove(
        entries.map((item) => item.id),
        index,
        index + offset,
      ),
    });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className="rounded-md border border-border/60 bg-background px-2 py-2"
    >
      <div className="flex items-start gap-2">
        <button
          type="button"
          {...attributes}
          {...listeners}
          disabled={disabled || !editable}
          aria-label={`Move queued message ${index + 1}`}
          className="mt-0.5 touch-none text-muted-foreground disabled:opacity-30"
        >
          <GripVertical className="size-4" />
        </button>
        <div className="min-w-0 flex-1">
          {editing ? (
            <>
              <textarea
                aria-label="Edit queued message"
                value={text}
                onChange={(event) => setText(event.target.value)}
                className="min-h-20 w-full rounded border border-border bg-background p-2 text-sm"
              />
              <div className="mt-1 flex gap-2">
                <Button
                  size="xs"
                  disabled={disabled || (!text.trim() && entry.attachments.length === 0)}
                  onClick={() => {
                    void onUpdate({ action: "edit", messageId: entry.id, text }).then((ok) => {
                      if (ok) setEditing(false);
                    });
                  }}
                >
                  Save
                </Button>
                <Button size="xs" variant="ghost" onClick={() => setEditing(false)}>
                  Cancel
                </Button>
              </div>
            </>
          ) : (
            <p className="line-clamp-3 whitespace-pre-wrap break-words text-sm">
              {entry.text || "Attached files"}
            </p>
          )}
          {entry.attachments.length > 0 && (
            <p className="mt-1 truncate text-xs text-muted-foreground">
              {entry.attachments.map((attachment) => attachment.name).join(", ")}
            </p>
          )}
          <p
            role={entry.status === "failed" ? "alert" : undefined}
            className={`mt-1 text-xs ${entry.status === "failed" ? "text-destructive" : "text-muted-foreground"}`}
          >
            {entry.status === "failed"
              ? (entry.error ?? "Could not send")
              : entry.status === "sending"
                ? `Sending to ${providerLabel}…`
                : entry.status === "waiting"
                  ? `Waiting for ${providerLabel} to pick up this message`
                  : entry.deliveryMode === "after-turn"
                    ? "After the current task"
                    : entry.deliveryMode === "interrupt"
                      ? "Stop and send"
                      : "At the next step"}
          </p>
        </div>
        {editable && !editing && (
          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              size="icon-xs"
              variant="ghost"
              title="Edit message"
              aria-label="Edit queued message"
              disabled={disabled}
              onClick={() => {
                setText(entry.text);
                setEditing(true);
              }}
            >
              <Pencil className="size-3.5" />
            </Button>
            <Button
              size="icon-xs"
              variant="ghost"
              title="Remove message"
              aria-label="Remove queued message"
              disabled={disabled}
              onClick={() => update({ action: "remove", messageId: entry.id })}
            >
              <X className="size-3.5" />
            </Button>
          </div>
        )}
      </div>
      {editable && !editing && (
        <div className="ml-6 mt-2 flex flex-wrap items-center gap-1">
          <Button
            size="xs"
            variant="outline"
            disabled={disabled}
            title="Deliver at the agent's next safe step"
            onClick={() => update({ action: "send", messageId: entry.id, deliveryMode: "steer" })}
          >
            <Send className="size-3" />
            Send now
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={disabled}
            title="Cancel current work, then send this message"
            onClick={() =>
              update({ action: "send", messageId: entry.id, deliveryMode: "interrupt" })
            }
          >
            <Square className="size-3" />
            Stop and send
          </Button>
          {entry.status === "failed" && (
            <Button
              size="xs"
              variant="ghost"
              disabled={disabled}
              onClick={() =>
                update({ action: "send", messageId: entry.id, deliveryMode: "after-turn" })
              }
            >
              Retry in queue
            </Button>
          )}
          <div className="ml-auto flex">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Move message up"
              disabled={
                disabled ||
                index === 0 ||
                !["queued", "failed"].includes(entries[index - 1]?.status ?? "")
              }
              onClick={() => move(-1)}
            >
              <ArrowUp className="size-3" />
            </Button>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Move message down"
              disabled={
                disabled ||
                index === entries.length - 1 ||
                !["queued", "failed"].includes(entries[index + 1]?.status ?? "")
              }
              onClick={() => move(1)}
            >
              <ArrowDown className="size-3" />
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

export function MessageQueuePanel({ queue, providerLabel, disabled = false, onUpdate }: Props) {
  const [expanded, setExpanded] = useState(true);
  const [busy, setBusy] = useState(false);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  if (queue.entries.length === 0) return null;
  const update: Props["onUpdate"] = async (value) => {
    if (busy || disabled) return false;
    setBusy(true);
    try {
      return await onUpdate(value);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      aria-label="Message queue"
      className="mb-2 rounded-lg border border-border bg-muted/30 p-2"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="flex items-center gap-1.5 text-xs font-medium"
        >
          {expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          {queue.entries.length} in queue{queue.paused ? " · Paused" : ""}
        </button>
        <Button
          size="xs"
          variant="ghost"
          disabled={disabled || busy}
          onClick={() => {
            void update({ action: "pause", paused: !queue.paused });
          }}
        >
          {queue.paused ? <Play className="size-3" /> : <Pause className="size-3" />}
          {queue.paused ? "Resume" : "Pause"}
        </Button>
      </div>
      {expanded && (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={({ active, over }) => {
            if (!over || active.id === over.id) return;
            const ids = queue.entries.map((entry) => entry.id);
            const from = ids.findIndex((id) => id === active.id);
            const to = ids.findIndex((id) => id === over.id);
            if (from >= 0 && to >= 0)
              void update({ action: "reorder", messageIds: arrayMove(ids, from, to) });
          }}
        >
          <SortableContext
            items={queue.entries.map((entry) => entry.id)}
            strategy={verticalListSortingStrategy}
          >
            <ol className="mt-1 max-h-72 space-y-1.5 overflow-y-auto">
              {queue.entries.map((entry, index) => (
                <QueueRow
                  key={entry.id}
                  entry={entry}
                  index={index}
                  entries={queue.entries}
                  providerLabel={providerLabel}
                  disabled={disabled || busy}
                  onUpdate={update}
                />
              ))}
            </ol>
          </SortableContext>
        </DndContext>
      )}
    </section>
  );
}
