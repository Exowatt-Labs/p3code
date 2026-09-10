import { useState } from "react";
import { Alert, Pressable, ScrollView, TextInput, View } from "react-native";
import type {
  ClientOrchestrationCommand,
  EnvironmentId,
  MessageQueue,
  QueuedMessage,
  ThreadId,
} from "@t3tools/contracts";
import { AppText as Text } from "../../components/AppText";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

type Update = Extract<
  ClientOrchestrationCommand,
  { type: "thread.message-queue.update" }
>["update"];
function Action({
  label,
  disabled = false,
  onPress,
}: {
  label: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      className={`rounded-lg bg-adaptive-neutral-200-800 px-3 py-2 ${disabled ? "opacity-40" : ""}`}
    >
      <Text className="text-xs text-adaptive-neutral-950-50">{label}</Text>
    </Pressable>
  );
}
function Row({
  entry,
  index,
  queue,
  busy,
  update,
}: {
  entry: QueuedMessage;
  index: number;
  queue: MessageQueue;
  busy: boolean;
  update: (value: Update) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(entry.text);
  const editable = entry.status === "queued" || entry.status === "failed";
  const move = (offset: number) => {
    const ids = queue.entries.map((item) => item.id);
    const [id] = ids.splice(index, 1);
    if (!id) return;
    ids.splice(index + offset, 0, id);
    void update({ action: "reorder", messageIds: ids });
  };
  return (
    <View className="gap-1 rounded-lg border border-adaptive-neutral-200-white-a6 p-2">
      {editing ? (
        <TextInput
          accessibilityLabel="Edit queued message"
          multiline
          value={text}
          onChangeText={setText}
          className="min-h-16 rounded-lg bg-adaptive-neutral-200-800 p-2 text-adaptive-neutral-950-50"
        />
      ) : (
        <Text numberOfLines={2} className="text-sm text-adaptive-neutral-950-50">
          {entry.text || "Attached files"}
        </Text>
      )}
      {entry.attachments.length > 0 && (
        <Text className="text-xs text-adaptive-neutral-600-400">
          {entry.attachments.map((item) => item.name).join(", ")}
        </Text>
      )}
      <Text accessibilityLiveRegion="polite" className="text-xs text-adaptive-neutral-600-400">
        {entry.status === "failed"
          ? (entry.error ?? "Could not send")
          : entry.status === "waiting"
            ? "Waiting for the agent to pick up this message"
            : entry.status === "sending"
              ? "Sending to agent…"
              : "After the current task"}
      </Text>
      {editable && (
        <View className="flex-row flex-wrap gap-2">
          {editing ? (
            <>
              <Action
                label="Save"
                disabled={busy || (!text.trim() && entry.attachments.length === 0)}
                onPress={() => {
                  void update({ action: "edit", messageId: entry.id, text }).then((ok) => {
                    if (ok) setEditing(false);
                  });
                }}
              />
              <Action label="Cancel" onPress={() => setEditing(false)} />
            </>
          ) : (
            <>
              <Action
                label="Send now"
                disabled={busy}
                onPress={() => {
                  void update({ action: "send", messageId: entry.id, deliveryMode: "steer" });
                }}
              />
              <Action
                label="Stop and send"
                disabled={busy}
                onPress={() => {
                  void update({ action: "send", messageId: entry.id, deliveryMode: "interrupt" });
                }}
              />
              <Action
                label="Edit"
                disabled={busy}
                onPress={() => {
                  setText(entry.text);
                  setEditing(true);
                }}
              />
              <Action
                label="Remove"
                disabled={busy}
                onPress={() => {
                  void update({ action: "remove", messageId: entry.id });
                }}
              />
              <Action
                label="Move up"
                disabled={
                  busy ||
                  index === 0 ||
                  !["queued", "failed"].includes(queue.entries[index - 1]?.status ?? "")
                }
                onPress={() => move(-1)}
              />
              <Action
                label="Move down"
                disabled={
                  busy ||
                  index === queue.entries.length - 1 ||
                  !["queued", "failed"].includes(queue.entries[index + 1]?.status ?? "")
                }
                onPress={() => move(1)}
              />
              {entry.status === "failed" && (
                <Action
                  label="Retry in queue"
                  disabled={busy}
                  onPress={() => {
                    void update({
                      action: "send",
                      messageId: entry.id,
                      deliveryMode: "after-turn",
                    });
                  }}
                />
              )}
            </>
          )}
        </View>
      )}
    </View>
  );
}
export function MessageQueuePanel({
  queue,
  environmentId,
  threadId,
  disabled,
  onCompose,
}: {
  queue: MessageQueue;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  disabled: boolean;
  onCompose: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const updateQueue = useAtomCommand(threadEnvironment.updateMessageQueue);
  if (!queue.entries.length) return null;
  const update = async (value: Update) => {
    if (busy || disabled) return false;
    setBusy(true);
    try {
      const result = await updateQueue({
        environmentId,
        input: { threadId, expectedRevision: queue.revision, update: value },
      });
      if (result._tag === "Failure") {
        Alert.alert(
          "Queue could not update",
          "Reconnect or check whether the queue changed on another device, then try again.",
        );
        return false;
      }
      return true;
    } finally {
      setBusy(false);
    }
  };
  return (
    <View className="mx-3 mb-1 gap-1 rounded-lg border border-adaptive-neutral-200-white-a6 bg-adaptive-neutral-100-900 px-2 py-1">
      <View className="flex-row items-center gap-2">
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
          className="min-w-0 flex-1 py-1"
        >
          <Text numberOfLines={1} className="font-t3-bold text-xs text-adaptive-neutral-950-50">
            {queue.entries.length} in queue{queue.paused ? " · Paused" : ""} {expanded ? "⌃" : "⌄"}
          </Text>
          {!expanded && (
            <Text numberOfLines={1} className="text-xs text-adaptive-neutral-600-400">
              {queue.entries.some((entry) => entry.status === "failed")
                ? "Delivery needs attention"
                : queue.entries[0]?.text || "Attached files"}
            </Text>
          )}
        </Pressable>
        <Action
          label={queue.paused ? "Resume" : "Pause"}
          disabled={busy || disabled}
          onPress={() => {
            void update({ action: "pause", paused: !queue.paused });
          }}
        />
        <Action
          label="+ Add"
          onPress={() => {
            setExpanded(false);
            onCompose();
          }}
          disabled={disabled}
        />
      </View>
      {expanded && (
        <ScrollView
          style={{ maxHeight: 180 }}
          keyboardShouldPersistTaps="handled"
          nestedScrollEnabled
          contentContainerStyle={{ gap: 8 }}
        >
          {queue.entries.map((entry, index) => (
            <Row
              key={entry.id}
              entry={entry}
              index={index}
              queue={queue}
              busy={busy || disabled}
              update={update}
            />
          ))}
        </ScrollView>
      )}
    </View>
  );
}
