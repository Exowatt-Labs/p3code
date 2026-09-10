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
  ChevronDown,
  ChevronRight,
  GripVertical,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  X,
} from "lucide-react";
import type { ClientOrchestrationCommand, MessageQueue, QueuedMessage } from "@t3tools/contracts";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";

type Update = Extract<
  ClientOrchestrationCommand,
  { type: "thread.message-queue.update" }
>["update"];
interface Props {
  queue: MessageQueue;
  providerLabel: string;
  disabled?: boolean;
  onUpdate: (update: Update) => Promise<boolean>;
  onCompose: () => void;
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
  const moveDisabled = (offset: number) => {
    const neighbor = entries[index + offset];
    return !neighbor || !["queued", "failed"].includes(neighbor.status);
  };
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className="flex items-start gap-1.5 rounded px-1 py-1.5 hover:bg-muted/50"
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        disabled={disabled || !editable || editing}
        aria-label={`Move queued message ${index + 1}`}
        className="mt-1 touch-none text-muted-foreground disabled:opacity-30"
      >
        <GripVertical className="size-3.5" />
      </button>
      <div className="min-w-0 flex-1">
        {editing ? (
          <>
            <textarea
              aria-label="Edit queued message"
              value={text}
              onChange={(event) => setText(event.target.value)}
              className="min-h-16 w-full rounded border border-border bg-background p-2 text-sm"
            />
            <div className="mt-1 flex gap-1">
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
          <p className="truncate text-sm">{entry.text || "Attached files"}</p>
        )}
        <p
          role={entry.status === "failed" ? "alert" : undefined}
          className={`line-clamp-2 text-xs ${entry.status === "failed" ? "text-destructive" : "text-muted-foreground"}`}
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
          {entry.attachments.length > 0 &&
            ` · ${entry.attachments.length} attachment${entry.attachments.length === 1 ? "" : "s"}`}
        </p>
      </div>
      {editable && !editing && (
        <div className="flex shrink-0 items-center">
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={`Actions for queued message ${index + 1}`}
                  disabled={disabled}
                />
              }
            >
              <MoreHorizontal className="size-3.5" />
            </MenuTrigger>
            <MenuPopup align="end" side="top">
              <MenuItem
                onClick={() => {
                  setText(entry.text);
                  setEditing(true);
                }}
              >
                Edit message
              </MenuItem>
              <MenuItem
                onClick={() =>
                  update({ action: "send", messageId: entry.id, deliveryMode: "steer" })
                }
              >
                Send now
              </MenuItem>
              <MenuItem
                onClick={() =>
                  update({ action: "send", messageId: entry.id, deliveryMode: "interrupt" })
                }
              >
                Stop and send
              </MenuItem>
              {entry.status === "failed" && (
                <MenuItem
                  onClick={() =>
                    update({ action: "send", messageId: entry.id, deliveryMode: "after-turn" })
                  }
                >
                  Retry in queue
                </MenuItem>
              )}
              <MenuItem disabled={moveDisabled(-1)} onClick={() => move(-1)}>
                Move up
              </MenuItem>
              <MenuItem disabled={moveDisabled(1)} onClick={() => move(1)}>
                Move down
              </MenuItem>
            </MenuPopup>
          </Menu>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`Remove queued message ${index + 1}`}
            disabled={disabled}
            onClick={() => update({ action: "remove", messageId: entry.id })}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      )}
    </li>
  );
}

export function MessageQueuePanel({
  queue,
  providerLabel,
  disabled = false,
  onUpdate,
  onCompose,
}: Props) {
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  if (queue.entries.length === 0) return null;
  const failedCount = queue.entries.filter((entry) => entry.status === "failed").length;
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
      className="mb-1 rounded-md border border-border/60 bg-muted/30 px-1.5 py-1"
    >
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          aria-label={`${queue.entries.length} queued messages`}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left text-xs"
        >
          {expanded ? (
            <ChevronDown className="size-3.5 shrink-0" />
          ) : (
            <ChevronRight className="size-3.5 shrink-0" />
          )}
          <span className="shrink-0 font-medium">
            {queue.entries.length} in queue{queue.paused ? " · Paused" : ""}
          </span>
          {failedCount > 0 ? (
            <span className="truncate text-destructive">{failedCount} need attention</span>
          ) : (
            !expanded && (
              <span className="truncate text-muted-foreground">
                {queue.entries[0]?.text || "Attached files"}
              </span>
            )
          )}
        </button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={queue.paused ? "Resume queue" : "Pause queue"}
          title={queue.paused ? "Resume queue" : "Pause queue"}
          disabled={disabled || busy}
          onClick={() => {
            void update({ action: "pause", paused: !queue.paused });
          }}
        >
          {queue.paused ? <Play className="size-3" /> : <Pause className="size-3" />}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          aria-label="Add another message to queue"
          disabled={disabled}
          onClick={() => {
            setExpanded(false);
            onCompose();
          }}
        >
          <Plus className="size-3" />
          Add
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
            <ol className="mt-1 max-h-44 overflow-y-auto border-t border-border/50 pt-1">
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
