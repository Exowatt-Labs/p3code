/**
 * exowatt: `/bots/$botId`, a plain chat with one FluxBot over the person's own token. Recent
 * threads, the messages of one, and a composer. Asks are shown, never answered: they link to the
 * thread in Lightspeed, which stays canonical for approvals and bot settings.
 */
import {
  type EnvironmentId,
  EXOWATT_LIGHTSPEED_DEFAULT_URL,
  type ExowattFluxbotsMessage,
  exowattFluxbotsRunSettled,
  exowattLightspeedBotSettingsUrl,
  exowattLightspeedBotUrl,
  exowattLightspeedThreadUrl,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { ExternalLinkIcon, LoaderIcon, PlusIcon, SettingsIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { isElectron } from "../../env";
import { useExowattFluxbotsStatus } from "../../hooks/useExowattFluxbots";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { exowattFluxbotsEnvironment } from "../../state/exowattFluxbots";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { Textarea } from "../ui/textarea";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ExowattBotAvatar } from "./ExowattSidebarBots";
import { exowattFailedChatThreadId } from "./exowattSidebarBotsLogic";

const MESSAGES_REFRESH_MS = 10_000;

type ThreadChoice =
  | { readonly kind: "latest" }
  | { readonly kind: "new" }
  | { readonly kind: "thread"; readonly id: string };

function failureReason(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  if (typeof error === "object" && error !== null && "reason" in error) {
    const reason = (error as { readonly reason?: unknown }).reason;
    if (typeof reason === "string" && reason.length > 0) return reason;
  }
  return error instanceof Error ? error.message : "FluxBots did not take the message.";
}

export function ExowattBotChat(props: { readonly botId: string }) {
  const { environmentId, status, error } = useExowattFluxbotsStatus();
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none isolate">
      {environmentId === null || status === null ? (
        <ChatShell title="Bot" message={error ?? "Waiting for the server…"} />
      ) : !status.configured ? (
        <ChatShell
          title="Bot"
          message="Connect FluxBots in Settings › Sharing & access to chat with your bots."
        />
      ) : (
        <ExowattBotChatBody
          key={props.botId}
          environmentId={environmentId}
          botId={props.botId}
          lightspeedUrl={status.lightspeedUrl}
        />
      )}
    </SidebarInset>
  );
}

function ChatShell(props: { readonly title: string; readonly message: string }) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
      <WorkspacePageHeader electron={isElectron}>
        <WorkspaceBreadcrumb ariaLabel="Bot breadcrumb">
          <WorkspaceBreadcrumbItem current>
            <h1>{props.title}</h1>
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
      </WorkspacePageHeader>
      <p className="px-6 py-8 text-sm text-muted-foreground">{props.message}</p>
    </div>
  );
}

function ExowattBotChatBody(props: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly lightspeedUrl: string;
}) {
  const { environmentId, botId } = props;
  const lightspeedUrl = props.lightspeedUrl || EXOWATT_LIGHTSPEED_DEFAULT_URL;
  // The route is reachable by URL with the section off; then skip the attention refresh.
  const sidebarEnabled = useClientSettings((settings) => settings["exowatt.fluxbotsSidebar"]);
  const bots = useEnvironmentQuery(exowattFluxbotsEnvironment.bots({ environmentId, input: {} }));
  const attention = useEnvironmentQuery(
    sidebarEnabled ? exowattFluxbotsEnvironment.attention({ environmentId, input: {} }) : null,
  );
  const threads = useEnvironmentQuery(
    exowattFluxbotsEnvironment.threads({ environmentId, input: { botId } }),
  );
  const [choice, setChoice] = useState<ThreadChoice>({ kind: "latest" });
  const threadId =
    choice.kind === "thread"
      ? choice.id
      : choice.kind === "latest"
        ? (threads.data?.items[0]?.id ?? null)
        : null;
  const messages = useEnvironmentQuery(
    threadId === null
      ? null
      : exowattFluxbotsEnvironment.messages({ environmentId, input: { threadId } }),
  );
  const [runId, setRunId] = useState<string | null>(null);
  const run = useEnvironmentQuery(
    runId === null
      ? null
      : exowattFluxbotsEnvironment.runStatus({ environmentId, input: { runId } }),
  );
  const startChat = useAtomCommand(exowattFluxbotsEnvironment.startChat, { reportFailure: false });
  const sendMessage = useAtomCommand(exowattFluxbotsEnvironment.sendMessage, {
    reportFailure: false,
  });
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const refreshMessages = messages.refresh;
  const refreshThreads = threads.refresh;
  const runUpdatedAt = run.dataUpdatedAt;
  const runSettled = run.data !== null && exowattFluxbotsRunSettled(run.data.status);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- each run-status poll re-reads the thread from FluxBots, an external store with no push here
  useEffect(() => {
    if (runUpdatedAt === 0) return;
    refreshMessages();
    if (runSettled) refreshThreads();
  }, [runUpdatedAt, runSettled, refreshMessages, refreshThreads]);

  const thinking = runId !== null && !runSettled && run.error === null;
  // The run poll above covers our own run; this picks up replies to runs started elsewhere and
  // asks answered in Lightspeed.
  const refreshOpenThread = useEffectEvent(() => refreshMessages());
  const pollThread = threadId !== null && !thinking;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- slow poll of the open FluxBots thread while mounted; FluxBots has no push here
  useEffect(() => {
    if (!pollThread) return;
    const interval = window.setInterval(() => refreshOpenThread(), MESSAGES_REFRESH_MS);
    return () => window.clearInterval(interval);
  }, [pollThread]);

  const bot = bots.data?.find((candidate) => candidate.id === botId) ?? null;
  const waitingHere = (attention.data?.items ?? []).filter((item) => item.botId === botId);
  const parked = run.data?.status === "waiting_input" || run.data?.status === "waiting_approval";

  const send = async () => {
    const text = draft.trim();
    if (text.length === 0 || sending || (choice.kind === "latest" && threads.isPending)) return;
    setSending(true);
    setSendError(null);
    if (threadId === null) {
      const result = await startChat({ environmentId, input: { botId, text } });
      setSending(false);
      if (result._tag === "Success") {
        setDraft("");
        setChoice({ kind: "thread", id: result.value.threadId });
        setRunId(result.value.runId);
        refreshThreads();
      } else if (result._tag === "Failure") {
        setSendError(failureReason(result.cause));
        // The thread exists even though the message failed; select it so a retry posts there.
        const createdThreadId = exowattFailedChatThreadId(Cause.squash(result.cause));
        if (createdThreadId !== null) setChoice({ kind: "thread", id: createdThreadId });
        refreshThreads();
      }
      return;
    }
    const result = await sendMessage({ environmentId, input: { threadId, text } });
    setSending(false);
    if (result._tag === "Success") {
      setDraft("");
      setRunId(result.value.runId);
      refreshMessages();
    } else if (result._tag === "Failure") {
      setSendError(failureReason(result.cause));
    }
  };

  // A pending send finishes into the conversation it started in, so the picker waits for it.
  const selectThread = (next: ThreadChoice) => {
    if (sending) return;
    setChoice(next);
    setRunId(null);
    setSendError(null);
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
      <WorkspacePageHeader electron={isElectron}>
        <div className="flex w-full min-w-0 items-center gap-2">
          <WorkspaceBreadcrumb ariaLabel="Bot breadcrumb" className="min-w-0">
            <WorkspaceBreadcrumbItem current>
              <h1 className="flex items-center gap-2">
                {bot ? <ExowattBotAvatar bot={bot} className="size-6" /> : null}
                <span className="truncate">{bot?.name ?? (bots.isPending ? "Bot" : botId)}</span>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          <div className="ms-auto flex shrink-0 items-center gap-1">
            <Button
              size="sm"
              variant="ghost-muted"
              render={
                <a
                  href={exowattLightspeedBotUrl(lightspeedUrl, botId)}
                  target="_blank"
                  rel="noreferrer"
                />
              }
            >
              <ExternalLinkIcon />
              Open in Lightspeed
            </Button>
            <Button
              size="sm"
              variant="ghost-muted"
              render={
                <a
                  href={exowattLightspeedBotSettingsUrl(lightspeedUrl, botId)}
                  target="_blank"
                  rel="noreferrer"
                />
              }
            >
              <SettingsIcon />
              Settings in Lightspeed
            </Button>
          </div>
        </div>
      </WorkspacePageHeader>
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="Recent chats"
          className="hidden w-56 shrink-0 flex-col gap-1 overflow-y-auto border-e border-border p-2 md:flex"
        >
          <Button
            size="sm"
            variant="outline"
            disabled={sending}
            onClick={() => selectThread({ kind: "new" })}
          >
            <PlusIcon />
            New chat
          </Button>
          {threads.error ? (
            <p className="px-2 text-xs text-destructive-foreground">{threads.error}</p>
          ) : null}
          {(threads.data?.items ?? []).map((thread) => (
            <button
              key={thread.id}
              type="button"
              disabled={sending}
              onClick={() => selectThread({ kind: "thread", id: thread.id })}
              className={cn(
                "flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-60",
                thread.id === threadId && "bg-accent text-foreground",
              )}
            >
              <span className="min-w-0 flex-1 truncate">{thread.title ?? "Untitled chat"}</span>
              {thread.unreadCount > 0 ? (
                <span className="text-xs tabular-nums text-muted-foreground">
                  {thread.unreadCount}
                </span>
              ) : null}
            </button>
          ))}
        </nav>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <div className="mx-auto flex w-full max-w-3xl flex-col gap-3">
              {waitingHere.map((item) => (
                <WaitingCallout
                  key={`${item.kind}:${item.threadId ?? ""}:${item.since}`}
                  text={item.summary ?? "This bot is waiting on you."}
                  href={
                    item.threadId
                      ? exowattLightspeedThreadUrl(lightspeedUrl, botId, item.threadId)
                      : exowattLightspeedBotUrl(lightspeedUrl, botId)
                  }
                />
              ))}
              {threadId === null ? (
                <p className="py-6 text-sm text-muted-foreground">
                  {threads.isPending ? "Loading chats…" : "Start a new chat below."}
                </p>
              ) : messages.error ? (
                <p className="text-sm text-destructive-foreground">{messages.error}</p>
              ) : (
                (messages.data?.items ?? []).map((message) => (
                  <BotMessage
                    key={message.id}
                    message={message}
                    threadHref={exowattLightspeedThreadUrl(lightspeedUrl, botId, threadId)}
                  />
                ))
              )}
              {thinking ? (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <LoaderIcon className="size-3.5" />
                  Thinking…
                </p>
              ) : null}
              {parked && threadId !== null ? (
                <WaitingCallout
                  text="The bot is waiting on you."
                  href={exowattLightspeedThreadUrl(lightspeedUrl, botId, threadId)}
                />
              ) : null}
              {run.data?.status === "failed" ? (
                <p className="text-sm text-destructive-foreground">The run failed.</p>
              ) : null}
            </div>
          </div>
          <div className="border-t border-border px-5 py-3">
            <div className="mx-auto flex w-full max-w-3xl flex-col gap-1.5">
              <Textarea
                variant="lit"
                aria-label={`Message ${bot?.name ?? "the bot"}`}
                placeholder={`Message ${bot?.name ?? "the bot"}…`}
                value={draft}
                disabled={sending || (choice.kind === "latest" && threads.isPending)}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void send();
                  }
                }}
              />
              {run.data?.status === "unavailable" && run.data.reason ? (
                <p className="text-xs text-destructive-foreground">{run.data.reason}</p>
              ) : null}
              {sendError ? (
                <p className="text-xs text-destructive-foreground">{sendError}</p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Enter sends, Shift+Enter adds a line.
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function WaitingCallout(props: { readonly text: string; readonly href: string }) {
  return (
    <div className="flex items-center gap-3 rounded-md border border-warning/30 bg-warning/8 px-3 py-2 text-sm">
      <Badge size="sm" variant="warning">
        Waiting on you
      </Badge>
      <span className="min-w-0 flex-1 truncate">{props.text}</span>
      <a
        href={props.href}
        target="_blank"
        rel="noreferrer"
        className="shrink-0 text-xs underline underline-offset-2"
      >
        Answer in Lightspeed
      </a>
    </div>
  );
}

function BotMessage(props: {
  readonly message: ExowattFluxbotsMessage;
  readonly threadHref: string;
}) {
  const { message } = props;
  const fromPerson = message.authorKind === "user";
  return (
    <div
      className={cn(
        "flex flex-col gap-1.5",
        fromPerson && "ms-auto max-w-[85%] rounded-lg bg-accent px-3 py-2",
      )}
    >
      {message.text.length > 0 ? <ChatMarkdown text={message.text} cwd={undefined} /> : null}
      {message.asks.map((ask) =>
        ask.status === "pending" ? (
          <WaitingCallout key={ask.requestId} text={ask.prompt} href={props.threadHref} />
        ) : (
          <p key={ask.requestId} className="text-xs text-muted-foreground">
            Asked: {ask.prompt} ({ask.status})
          </p>
        ),
      )}
      {message.chips.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {message.chips.map((chip) => (
            <Badge key={chip} size="sm" variant="outline">
              {chip.replace(/_/g, " ")}
            </Badge>
          ))}
        </div>
      ) : null}
    </div>
  );
}
