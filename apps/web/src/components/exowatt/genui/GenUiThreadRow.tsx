/**
 * Exowatt: a generated view's thread row and its peek. A row shows the
 * thread's icon chip, title, detail and a snippet of what it did last, with
 * the main action on the row and the thread controls in a ⋯ menu. Clicking
 * the row opens a peek (latest signal, last messages, a quick reply box)
 * without leaving the tab.
 */
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ExowattThreadSignal, GenUiAction, GenUiRowItem } from "@t3tools/contracts";
import { Option } from "effect";
import {
  BellOffIcon,
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  MessageSquareReplyIcon,
  MoreHorizontalIcon,
  RocketIcon,
  RotateCcwIcon,
  SquareIcon,
  ThumbsUpIcon,
} from "lucide-react";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { cn } from "../../../lib/utils";
import { useEnvironmentThread } from "../../../state/threads";
import { buildThreadRouteParams } from "../../../threadRoutes";
import { Button } from "../../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../ui/menu";
import { Sheet, SheetPopup } from "../../ui/sheet";
import { Textarea } from "../../ui/textarea";
import { toastManager } from "../../ui/toast";
import { ExowattFontAwesomeGlyph, useExowattThreadIconName } from "../ExowattThreadIcon";
import { clip, splitLeadingEmoji, tidyEmoji } from "./genUiText";

export type GenUiRunner = (action: GenUiAction) => void;
type ActionItem = GenUiRowItem;

/** The words the Push control sends. */
export const PUSH_TEXT = "Push: finish this end to end, verify it, and report back.";
/** The words Restart sends after interrupting a stuck turn. */
export const RESTART_TEXT =
  "Restart: your last turn stalled or failed. Pick up where you left off, finish it, and report back.";

/** P3's own icon for a thread, for rows whose title has no emoji. */
function ThreadGlyph({ thread }: { readonly thread: EnvironmentThreadShell }) {
  const icon = useExowattThreadIconName(thread.environmentId, thread.id, thread.title);
  return <ExowattFontAwesomeGlyph icon={icon} className="size-3.5" />;
}

const isWorking = (thread: EnvironmentThreadShell | null) =>
  thread?.latestRun !== null &&
  thread?.latestRun !== undefined &&
  ["preparing", "queued", "starting", "running"].includes(thread.latestRun.status);

/** The thread's newest assistant message, for rows with no snippet or signal. */
export function LatestReplySnippet({ thread }: { readonly thread: EnvironmentThreadShell }) {
  const state = useEnvironmentThread(thread.environmentId, thread.id);
  const messages = Option.match(state.data, {
    onNone: () => [],
    onSome: (projection) => projection.messages,
  });
  const latest = messages.findLast((message) => message.role === "assistant" && !message.streaming);
  if (!latest) return null;
  return <SnippetLine text={latest.text} />;
}

function SnippetLine({ text }: { readonly text: string }) {
  return (
    <span className="line-clamp-2 text-xs leading-4 text-muted-foreground">
      {clip(tidyEmoji(text, false), 150)}
    </span>
  );
}

export function ThreadRow({
  item,
  run,
  thread,
  signal,
  onPeek,
}: {
  readonly item: ActionItem;
  readonly run: GenUiRunner;
  readonly thread: EnvironmentThreadShell | null;
  /** The thread's newest open signal, the fallback snippet. */
  readonly signal: ExowattThreadSignal | null;
  readonly onPeek: (threadId: string, reply: boolean) => void;
}) {
  const { emoji, rest } = splitLeadingEmoji(item.title);
  const threadId = item.threadId;
  const actions = item.actions ?? [];
  const main = actions.find((action) => action.primary) ?? actions[0] ?? null;
  const others = actions.filter((action) => action !== main);
  const snippet = item.snippet ?? (signal ? (signal.detail ?? signal.title) : null);
  const router = useRouter();
  const copyLink = (id: string) => {
    if (!thread) return;
    const { href } = router.buildLocation({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams({ environmentId: thread.environmentId, threadId: thread.id }),
    });
    void navigator.clipboard
      .writeText(new URL(href, window.location.origin).toString())
      .then(() => toastManager.add({ type: "success", title: "Link copied" }))
      .catch(() => toastManager.add({ type: "error", title: `Could not copy the link to ${id}` }));
  };
  const control = (action: GenUiAction["action"], label: string): GenUiAction => ({
    label,
    action,
    ...(threadId ? { threadId } : {}),
  });

  return (
    <li
      className={cn(
        "gu-hover group flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5",
        thread && "cursor-pointer",
      )}
      data-thread-row={thread ? thread.id : undefined}
      onClick={thread ? () => onPeek(thread.id, false) : undefined}
    >
      <span
        aria-hidden
        // The chip carries the row's lane; quiet rows get a plain chip.
        data-tone={item.lane ?? "neutral"}
        className={cn(
          "grid size-7 shrink-0 place-items-center rounded-lg text-sm leading-none",
          item.lane && item.lane !== "neutral"
            ? "gu-tone-soft gu-tone-text"
            : "gu-raised text-muted-foreground",
        )}
      >
        {emoji ??
          (thread ? (
            <ThreadGlyph thread={thread} />
          ) : (
            <span className="text-xs font-semibold">{rest.slice(0, 1).toUpperCase()}</span>
          ))}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="max-w-full shrink-0 truncate text-sm leading-5 font-medium">{rest}</span>
          {item.detail ? (
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {tidyEmoji(item.detail, false)}
            </span>
          ) : null}
        </span>
        {snippet ? (
          <SnippetLine text={snippet} />
        ) : thread ? (
          <LatestReplySnippet thread={thread} />
        ) : null}
      </span>
      {/* Buttons act on their own; a click on them never opens the peek. */}
      <span
        className="flex shrink-0 items-center gap-1"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        role="presentation"
      >
        {main ? (
          <Button
            size="xs"
            variant={main.primary ? "default" : "outline"}
            className="min-w-14"
            onClick={() => run(main)}
          >
            {main.label}
          </Button>
        ) : null}
        {threadId || others.length > 0 ? (
          <Menu>
            <MenuTrigger
              render={
                <Button aria-label={`More for ${rest}`} size="icon-xs" variant="ghost-muted">
                  <MoreHorizontalIcon />
                </Button>
              }
            />
            <MenuPopup align="end">
              {others.map((action) => (
                <MenuItem key={`${action.action}:${action.label}`} onClick={() => run(action)}>
                  <CheckIcon />
                  {action.label}
                </MenuItem>
              ))}
              {others.length > 0 && threadId ? <MenuSeparator /> : null}
              {threadId ? (
                <>
                  <MenuItem onClick={() => run(control("open_thread", "Open"))}>
                    <ExternalLinkIcon />
                    Open thread
                  </MenuItem>
                  <MenuItem onClick={() => onPeek(threadId, true)}>
                    <MessageSquareReplyIcon />
                    Quick reply
                  </MenuItem>
                  <MenuItem onClick={() => run(control("say_yes", "Yes"))}>
                    <ThumbsUpIcon />
                    Yes
                  </MenuItem>
                  <MenuItem onClick={() => run(control("push_thread", "Push"))}>
                    <RocketIcon />
                    Push (finish it)
                  </MenuItem>
                  <MenuItem onClick={() => run(control("settle_thread", "Settle"))}>
                    <CheckIcon />
                    Settle
                  </MenuItem>
                  <MenuItem onClick={() => run(control("snooze_thread", "Snooze"))}>
                    <BellOffIcon />
                    Snooze 3 hours
                  </MenuItem>
                  <MenuItem onClick={() => run(control("restart_thread", "Restart"))}>
                    <RotateCcwIcon />
                    Restart
                  </MenuItem>
                  {isWorking(thread) ? (
                    <MenuItem onClick={() => run(control("interrupt_thread", "Interrupt"))}>
                      <SquareIcon />
                      Interrupt
                    </MenuItem>
                  ) : null}
                  <MenuSeparator />
                  <MenuItem onClick={() => copyLink(threadId)}>
                    <CopyIcon />
                    Copy link
                  </MenuItem>
                </>
              ) : null}
            </MenuPopup>
          </Menu>
        ) : null}
      </span>
    </li>
  );
}

/** A thread at a glance: its open signals, last messages and a reply box. */
export function ThreadPeek({
  thread,
  focusReply,
  signals,
  run,
  onSend,
  onClose,
}: {
  readonly thread: EnvironmentThreadShell | null;
  readonly focusReply: boolean;
  readonly signals: ReadonlyArray<ExowattThreadSignal>;
  readonly run: GenUiRunner;
  readonly onSend: (thread: EnvironmentThreadShell, text: string) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  return (
    <Sheet open={thread !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <SheetPopup side="right" showCloseButton={false}>
        {thread ? (
          <PeekBody
            key={thread.id}
            thread={thread}
            focusReply={focusReply}
            signals={signals.filter(
              (signal, index) =>
                signal.threadId === thread.id &&
                // Agents sometimes repeat a signal; show each line once.
                signals.findIndex(
                  (other) => other.threadId === thread.id && other.title === signal.title,
                ) === index,
            )}
            run={run}
            onSend={onSend}
            onClose={onClose}
          />
        ) : null}
      </SheetPopup>
    </Sheet>
  );
}

const LANE_BAR: Record<ExowattThreadSignal["lane"], string> = {
  green: "bg-success",
  yellow: "bg-warning",
  red: "bg-error",
  ui: "bg-border",
};

function PeekBody({
  thread,
  focusReply,
  signals,
  run,
  onSend,
  onClose,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly focusReply: boolean;
  readonly signals: ReadonlyArray<ExowattThreadSignal>;
  readonly run: GenUiRunner;
  readonly onSend: (thread: EnvironmentThreadShell, text: string) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const state = useEnvironmentThread(thread.environmentId, thread.id);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const messages = Option.match(state.data, {
    onNone: () => [],
    onSome: (projection) =>
      projection.messages.filter((message) => message.role !== "system").slice(-3),
  });
  const send = () => {
    const text = draft.trim();
    if (text === "" || sending) return;
    setSending(true);
    void onSend(thread, text).then((sent) => {
      setSending(false);
      if (sent) setDraft("");
    });
  };
  const open = () => {
    onClose();
    run({ label: "Open", action: "open_thread", threadId: thread.id });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-genui="" data-orchestrator-peek={thread.id}>
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-3">
        <h2 className="min-w-0 flex-1 truncate text-base font-semibold">{thread.title}</h2>
        <Button size="xs" variant="outline" onClick={open}>
          <ExternalLinkIcon />
          Open thread
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3">
        {signals.map((signal) => (
          <div
            key={signal.id}
            className="gu-card relative shrink-0 overflow-hidden rounded-lg py-2 pr-3 pl-4"
          >
            <span
              aria-hidden
              className={cn("absolute inset-y-0 left-0 w-1", LANE_BAR[signal.lane])}
            />
            <div className="text-sm font-medium">{tidyEmoji(signal.title)}</div>
            {signal.detail ? (
              <p className="mt-0.5 text-xs whitespace-pre-wrap text-muted-foreground">
                {signal.detail}
              </p>
            ) : null}
          </div>
        ))}
        {messages.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {state.status === "live" ? "No messages yet." : "Loading the last messages…"}
          </p>
        ) : (
          messages.map((message) => (
            <div key={message.id} className="flex shrink-0 flex-col gap-0.5">
              <span className="text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
                {message.role === "user" ? "You" : "Agent"}
              </span>
              <p className="text-sm whitespace-pre-wrap">
                {message.text.length > 900 ? `${message.text.slice(0, 900)}…` : message.text}
              </p>
            </div>
          ))
        )}
      </div>
      <div className="flex shrink-0 flex-col gap-2 border-t border-border px-4 py-3">
        <Textarea
          aria-label={`Reply to ${thread.title}`}
          autoFocus={focusReply}
          placeholder="Quick reply to this thread…"
          value={draft}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              send();
            }
          }}
        />
        <div className="flex items-center justify-end gap-2">
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => run({ label: "Push", action: "push_thread", threadId: thread.id })}
          >
            <RocketIcon />
            Push
          </Button>
          <Button size="xs" disabled={draft.trim() === "" || sending} onClick={send}>
            Send
          </Button>
        </div>
      </div>
    </div>
  );
}
