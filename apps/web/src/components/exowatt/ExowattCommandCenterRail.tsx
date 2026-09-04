import type { ProviderApprovalDecision, ScopedThreadRef } from "@t3tools/contracts";
import { memo, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import {
  commandCenterApprovalOptions,
  commandCenterInlineQuestion,
  formatAge,
  formatSettledSubagentNames,
  isNeedsYouStatus,
  threadKey,
  type ExowattCommandCenterAgentCard,
  type ExowattCommandCenterInboxItem,
  type ExowattCommandCenterPulse,
  type ExowattCommandCenterSubagentRow,
  type ExowattCommandCenterSupervisionState,
  type ExowattCommandCenterSupervisionView,
  type ExowattCommandCenterThreadLink,
  type ExowattCommandCenterThreadStatus,
} from "../../state/exowattCommandCenter.logic";

/** "7:21 PM" — the hour is enough on a rail that only shows the last day. */
function formatClockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}
import { ExowattAgentsViewToggle } from "./ExowattAgentsViewToggle";

// Calm by construction: hairlines and whitespace instead of borders and
// badges, a 6px dot plus one word for status, blue for motion, amber only
// for "needs you", red only for failed. Actions are text buttons.

type DotTone = "working" | "listening" | "attention" | "failed" | "done" | "idle";

function statusTone(status: ExowattCommandCenterThreadStatus): DotTone {
  switch (status) {
    case "working":
      return "working";
    case "listening":
      return "listening";
    case "approval":
    case "input":
      return "attention";
    case "failed":
      return "failed";
    case "done":
      return "done";
    case "idle":
      return "idle";
  }
}

function subagentTone(row: ExowattCommandCenterSubagentRow): DotTone {
  switch (row.status) {
    case "running":
      return "working";
    case "waiting":
      return "attention";
    case "failed":
      return "failed";
    case "completed":
      return "done";
    case "cancelled":
    case "idle":
      return "idle";
  }
}

const DOT_CLASS: Record<DotTone, string> = {
  working: "bg-blue-500",
  listening: "bg-transparent shadow-[inset_0_0_0_1.5px_var(--color-blue-500)]",
  attention: "bg-amber-500",
  failed: "bg-red-500",
  done: "bg-emerald-500",
  idle: "bg-muted-foreground/40",
};

const TEXT_CLASS: Partial<Record<DotTone, string>> = {
  attention: "text-amber-600 dark:text-amber-400",
  failed: "text-red-600 dark:text-red-400",
};

const BAR_CLASS: Record<DotTone, string> = {
  working: "bg-blue-500",
  listening: "bg-blue-500/60",
  attention: "bg-amber-500",
  failed: "bg-red-500",
  done: "bg-emerald-500/70",
  idle: "bg-muted-foreground/40",
};

export function CommandCenterDot({ tone, className }: { tone: DotTone; className?: string }) {
  return (
    <span
      aria-hidden
      data-tone={tone}
      className={cn("inline-block size-1.5 shrink-0 rounded-full", DOT_CLASS[tone], className)}
    />
  );
}

function Section({
  title,
  aside,
  children,
}: {
  title?: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col">
      {title ? (
        <h3 className="mb-3 flex items-baseline gap-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground/70">
          {title}
          {aside ? (
            <span className="ms-auto normal-case tracking-normal tabular-nums">{aside}</span>
          ) : null}
        </h3>
      ) : null}
      {children}
    </section>
  );
}

function TextButton({
  children,
  onClick,
  quiet = false,
  ariaLabel,
  disabled = false,
}: {
  children: ReactNode;
  onClick: () => void;
  quiet?: boolean;
  ariaLabel?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel}
      disabled={disabled}
      className={cn(
        "text-xs hover:underline focus-visible:underline focus-visible:outline-none",
        quiet ? "text-muted-foreground" : "text-blue-600 dark:text-blue-400",
        disabled && "pointer-events-none opacity-50",
      )}
    >
      {children}
    </button>
  );
}

export function CommandCenterPulse({ pulse }: { readonly pulse: ExowattCommandCenterPulse }) {
  const items: ReadonlyArray<{ tone: DotTone; value: number; label: string }> = [
    {
      tone: "attention",
      value: pulse.needsYou,
      label: pulse.needsYou === 1 ? "needs you" : "need you",
    },
    { tone: "working", value: pulse.working, label: "working" },
    { tone: "listening", value: pulse.listening, label: "listening" },
    { tone: "done", value: pulse.done, label: "done" },
    { tone: "failed", value: pulse.failed, label: "failed" },
  ];
  return (
    <p
      aria-label="Fleet pulse"
      className="flex flex-wrap gap-x-3.5 gap-y-1 text-[13px] text-muted-foreground"
    >
      {items.map((item) => (
        <span key={item.label} className="inline-flex items-center gap-1.5">
          <CommandCenterDot tone={item.value > 0 ? item.tone : "idle"} />
          <span className="font-medium tabular-nums text-foreground">{item.value}</span>
          {item.label}
        </span>
      ))}
    </p>
  );
}

const InboxRow = memo(function InboxRow({
  item,
  focused,
  responding,
  onRespondToApproval,
  onRespondToQuestion,
  onFocus,
  onOpen,
}: {
  readonly item: ExowattCommandCenterInboxItem;
  readonly focused: boolean;
  readonly responding: boolean;
  readonly onRespondToApproval: (
    item: ExowattCommandCenterInboxItem,
    decision: ProviderApprovalDecision,
  ) => Promise<void>;
  readonly onRespondToQuestion: (
    item: ExowattCommandCenterInboxItem,
    questionId: string,
    answer: string,
  ) => Promise<void>;
  readonly onFocus: (ref: ScopedThreadRef) => void;
  readonly onOpen: (ref: ScopedThreadRef) => void;
}) {
  const tone: DotTone = item.kind === "failed" ? "failed" : "attention";
  const kindLabel =
    item.kind === "approval" ? "wants to run" : item.kind === "question" ? "asks" : "failed";
  const approvalOptions = commandCenterApprovalOptions(item);
  const inlineQuestion = commandCenterInlineQuestion(item);
  return (
    <li
      data-inbox-kind={item.kind}
      aria-busy={responding || undefined}
      className="grid grid-cols-[0.5rem_minmax(0,1fr)] gap-x-3 border-t border-border/60 py-2.5 first:border-t-0 first:pt-0"
    >
      <CommandCenterDot tone={tone} className="mt-[7px]" />
      <div className="min-w-0">
        <div className="flex items-baseline gap-2 text-[13px]">
          <span className="min-w-0 truncate font-medium">{item.threadTitle}</span>
          <span className="truncate text-muted-foreground">{kindLabel}</span>
          <span className="ms-auto shrink-0 text-[11px] tabular-nums text-muted-foreground/70">
            {formatAge(item.ageMs)}
          </span>
        </div>
        <p
          className={cn(
            "mt-px break-words text-xs text-muted-foreground",
            item.kind === "approval" && "font-mono text-[11.5px]",
          )}
        >
          {item.detail}
        </p>
        <div className="mt-1.5 flex gap-4">
          {responding ? <span className="text-xs text-muted-foreground/70">Sending…</span> : null}
          {!responding
            ? approvalOptions.map((option) => (
                <TextButton
                  key={option.decision}
                  quiet={option.decision === "decline" || option.decision === "cancel"}
                  onClick={() => void onRespondToApproval(item, option.decision)}
                >
                  {option.label}
                </TextButton>
              ))
            : null}
          {!responding
            ? inlineQuestion?.options.map((option) => (
                <TextButton
                  key={option.label}
                  onClick={() =>
                    void onRespondToQuestion(item, inlineQuestion.questionId, option.label)
                  }
                >
                  {option.label}
                </TextButton>
              ))
            : null}
          {focused ? (
            <span className="text-xs text-muted-foreground/70">In view</span>
          ) : (
            <TextButton quiet onClick={() => onFocus(item.threadRef)}>
              {item.kind === "question" && inlineQuestion === null ? "Answer" : "Focus"}
            </TextButton>
          )}
          <TextButton quiet onClick={() => onOpen(item.threadRef)}>
            Open
          </TextButton>
        </div>
      </div>
    </li>
  );
});

export function CommandCenterInbox({
  items,
  focused,
  respondingKeys,
  onRespondToApproval,
  onRespondToQuestion,
  onFocus,
  onOpen,
}: {
  readonly items: ReadonlyArray<ExowattCommandCenterInboxItem>;
  readonly focused: ScopedThreadRef | null;
  readonly respondingKeys: ReadonlySet<string>;
  readonly onRespondToApproval: (
    item: ExowattCommandCenterInboxItem,
    decision: ProviderApprovalDecision,
  ) => Promise<void>;
  readonly onRespondToQuestion: (
    item: ExowattCommandCenterInboxItem,
    questionId: string,
    answer: string,
  ) => Promise<void>;
  readonly onFocus: (ref: ScopedThreadRef) => void;
  readonly onOpen: (ref: ScopedThreadRef) => void;
}) {
  return (
    <Section title="Needs you">
      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground/70">Nothing is waiting on you.</p>
      ) : (
        <ul className="flex flex-col">
          {items.map((item) => (
            <InboxRow
              key={item.key}
              item={item}
              responding={respondingKeys.has(item.key)}
              onRespondToApproval={onRespondToApproval}
              onRespondToQuestion={onRespondToQuestion}
              focused={
                focused !== null &&
                focused.environmentId === item.threadRef.environmentId &&
                focused.threadId === item.threadRef.threadId
              }
              onFocus={onFocus}
              onOpen={onOpen}
            />
          ))}
        </ul>
      )}
    </Section>
  );
}

function SubagentRow({ row }: { readonly row: ExowattCommandCenterSubagentRow }) {
  return (
    <li className="grid grid-cols-[0.375rem_minmax(0,1fr)_auto] items-baseline gap-x-2.5 text-xs">
      <CommandCenterDot tone={subagentTone(row)} className="relative -top-px" />
      <span className="min-w-0">
        <span className="block truncate font-medium">{row.title}</span>
        {row.detail ? (
          <span className="block truncate text-muted-foreground">{row.detail}</span>
        ) : null}
      </span>
      <span className="whitespace-nowrap text-[11px] tabular-nums text-muted-foreground/70">
        {row.meta}
      </span>
    </li>
  );
}

function ThreadLinkButton({
  link,
  fallback,
  onFocus,
}: {
  readonly link: ExowattCommandCenterThreadLink;
  readonly fallback: string;
  readonly onFocus: (ref: ScopedThreadRef) => void;
}) {
  if (link.title === null) return <span>{fallback}</span>;
  return (
    <button
      type="button"
      onClick={() => onFocus(link.threadRef)}
      className="truncate hover:underline focus-visible:underline focus-visible:outline-none"
    >
      {link.title}
    </button>
  );
}

/**
 * One quiet line of who this thread is connected to: "dispatched by
 * Command Center · watched by Command Center · forwarded 7:21 PM". Every part
 * comes from the data model; nothing is inferred. Absent when the thread
 * stands alone.
 */
function RelationLine({
  card,
  onFocus,
}: {
  readonly card: ExowattCommandCenterAgentCard;
  readonly onFocus: (ref: ScopedThreadRef) => void;
}) {
  const parts: ReactNode[] = [];
  if (card.dispatchedBy) {
    parts.push(
      <span key="dispatched" className="inline-flex min-w-0 gap-1">
        dispatched by
        <ThreadLinkButton link={card.dispatchedBy} fallback="a relay" onFocus={onFocus} />
      </span>,
    );
  }
  if (card.watchedBy.length > 0) {
    parts.push(
      <span key="watched" className="inline-flex min-w-0 items-center gap-1">
        <CommandCenterDot tone="listening" />
        watched by
        {card.watchedBy.map((link) => (
          <ThreadLinkButton
            key={threadKey(link.threadRef)}
            link={link}
            fallback="a relay"
            onFocus={onFocus}
          />
        ))}
      </span>,
    );
  }
  if (card.listeningTo.length > 0) {
    parts.push(
      <span key="listening" className="inline-flex min-w-0 items-center gap-1">
        <CommandCenterDot tone="listening" />
        listening to {card.listeningTo.length}{" "}
        {card.listeningTo.length === 1 ? "thread" : "threads"}
      </span>,
    );
  }
  if (card.forwardedAt) {
    parts.push(
      <span key="forwarded" className="tabular-nums">
        forwarded {formatClockTime(card.forwardedAt)}
      </span>,
    );
  }
  if (parts.length === 0) return null;
  return (
    <p
      data-relations
      className="mt-1 flex min-w-0 flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground"
    >
      {parts}
    </p>
  );
}

const AgentCard = memo(function AgentCard({
  card,
  onFocus,
  onOpen,
}: {
  readonly card: ExowattCommandCenterAgentCard;
  readonly onFocus: (ref: ScopedThreadRef) => void;
  readonly onOpen: (ref: ScopedThreadRef) => void;
}) {
  const tone = statusTone(card.status);
  const focused = card.relation === "focused";
  const settledNames = formatSettledSubagentNames(card.settledSubagents);
  return (
    <li
      data-thread-status={card.status}
      data-focused={focused ? "true" : undefined}
      className="border-t border-border/60 py-3 first:border-t-0 first:pt-0"
    >
      <div className="flex items-baseline gap-2 text-[13px]">
        <button
          type="button"
          onClick={() => (focused ? onOpen(card.threadRef) : onFocus(card.threadRef))}
          className="min-w-0 truncate text-left font-medium hover:underline focus-visible:underline focus-visible:outline-none"
          aria-label={focused ? `Open ${card.title}` : `Focus ${card.title}`}
        >
          {card.title}
        </button>
        {focused ? <span className="shrink-0 text-muted-foreground">this thread</span> : null}
        <span
          className={cn(
            "ms-auto inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground",
            TEXT_CLASS[tone],
          )}
        >
          <CommandCenterDot tone={tone} />
          {card.statusLabel}
        </span>
      </div>
      {card.progress.label ? (
        <p className="mt-0.5 truncate text-xs text-muted-foreground">{card.progress.label}</p>
      ) : null}
      {card.progress.fraction !== null ? (
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(card.progress.fraction * 100)}
          className="my-2 h-[3px] overflow-hidden rounded-full bg-border/60"
        >
          <div
            className={cn("h-full rounded-full", BAR_CLASS[tone])}
            style={{ width: `${Math.round(card.progress.fraction * 100)}%` }}
          />
        </div>
      ) : null}
      <p className="mt-1 flex gap-3 text-[11px] text-muted-foreground/70">
        <span className="truncate">{card.projectTitle}</span>
        <span className="ms-auto shrink-0">
          {card.isRelay ? "Relay · " : ""}
          {card.harnessLabel}
        </span>
      </p>
      <RelationLine card={card} onFocus={onFocus} />
      {card.liveSubagents.length > 0 || settledNames ? (
        <ul className="ms-3.5 mt-2 flex flex-col gap-1.5 border-l border-border/60 ps-3">
          {card.liveSubagents.map((row) => (
            <SubagentRow key={row.key} row={row} />
          ))}
          {settledNames ? (
            <li className="truncate text-xs text-muted-foreground/70">{settledNames} · done</li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
});

export function CommandCenterAgents({
  cards,
  onFocus,
  onOpen,
}: {
  readonly cards: ReadonlyArray<ExowattCommandCenterAgentCard>;
  readonly onFocus: (ref: ScopedThreadRef) => void;
  readonly onOpen: (ref: ScopedThreadRef) => void;
}) {
  const liveSubagents = cards.reduce((sum, card) => sum + card.liveSubagents.length, 0);
  const aside = `${cards.length} · ${liveSubagents} ${liveSubagents === 1 ? "subagent" : "subagents"} live`;
  return (
    <Section title="Agents" aside={aside}>
      {cards.length === 0 ? (
        <p className="text-xs text-muted-foreground/70">
          Threads show up here while they run and for a day after they finish.
        </p>
      ) : (
        <ul className="flex flex-col">
          {cards.map((card) => (
            <AgentCard key={card.key} card={card} onFocus={onFocus} onOpen={onOpen} />
          ))}
        </ul>
      )}
    </Section>
  );
}

function supervisionTone(state: ExowattCommandCenterSupervisionState): DotTone {
  switch (state) {
    case "held":
      return "failed";
    case "resumed":
    case "restarted":
      return "working";
    case "healthy":
      return "done";
  }
}

/**
 * Threads the quiet server-side supervisor is keeping alive. Healthy rows
 * say so in one word; a hold is the only thing here that asks for a click.
 */
export function CommandCenterSupervision({
  cards,
  releasingKeys,
  onReleaseHold,
  onFocus,
}: {
  readonly cards: ReadonlyArray<ExowattCommandCenterAgentCard>;
  readonly releasingKeys: ReadonlySet<string>;
  readonly onReleaseHold: (card: ExowattCommandCenterAgentCard) => Promise<void>;
  readonly onFocus: (ref: ScopedThreadRef) => void;
}) {
  const supervised = cards.filter(
    (
      card,
    ): card is ExowattCommandCenterAgentCard & {
      supervision: ExowattCommandCenterSupervisionView;
    } => card.supervision !== null,
  );
  if (supervised.length === 0) return null;
  const held = supervised.filter((card) => card.supervision.state === "held").length;
  return (
    <Section title="Kept alive" aside={held > 0 ? `${held} held` : `${supervised.length}`}>
      <ul className="flex flex-col gap-1.5">
        {supervised.map((card) => {
          const tone = supervisionTone(card.supervision.state);
          const releasing = releasingKeys.has(card.key);
          return (
            <li
              key={card.key}
              data-supervision-state={card.supervision.state}
              className="grid grid-cols-[0.5rem_minmax(0,1fr)] gap-x-3 text-xs"
            >
              <CommandCenterDot tone={tone} className="mt-[5px]" />
              <div className="min-w-0">
                <div className="flex min-w-0 items-baseline gap-2">
                  <button
                    type="button"
                    onClick={() => onFocus(card.threadRef)}
                    className="min-w-0 truncate font-medium hover:underline focus-visible:underline focus-visible:outline-none"
                  >
                    {card.title}
                  </button>
                  <span className={cn("truncate text-muted-foreground", TEXT_CLASS[tone])}>
                    {card.supervision.label}
                  </span>
                  {card.supervision.supervisor?.title ? (
                    <span className="ms-auto shrink-0 text-[11px] text-muted-foreground/70">
                      by {card.supervision.supervisor.title}
                    </span>
                  ) : null}
                </div>
                {card.supervision.state === "held" ? (
                  <div className="mt-1 flex gap-4">
                    {releasing ? (
                      <span className="text-muted-foreground/70">Releasing…</span>
                    ) : (
                      <TextButton onClick={() => void onReleaseHold(card)}>Release hold</TextButton>
                    )}
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

export function ExowattCommandCenterRail({
  pulse,
  inbox,
  cards,
  focused,
  respondingInboxKeys,
  releasingHoldKeys,
  onRespondToApproval,
  onRespondToQuestion,
  onReleaseHold,
  onFocus,
  onOpen,
  className,
}: {
  readonly pulse: ExowattCommandCenterPulse;
  readonly inbox: ReadonlyArray<ExowattCommandCenterInboxItem>;
  readonly cards: ReadonlyArray<ExowattCommandCenterAgentCard>;
  readonly focused: ScopedThreadRef | null;
  readonly respondingInboxKeys: ReadonlySet<string>;
  readonly releasingHoldKeys: ReadonlySet<string>;
  readonly onRespondToApproval: (
    item: ExowattCommandCenterInboxItem,
    decision: ProviderApprovalDecision,
  ) => Promise<void>;
  readonly onRespondToQuestion: (
    item: ExowattCommandCenterInboxItem,
    questionId: string,
    answer: string,
  ) => Promise<void>;
  readonly onReleaseHold: (card: ExowattCommandCenterAgentCard) => Promise<void>;
  readonly onFocus: (ref: ScopedThreadRef) => void;
  readonly onOpen: (ref: ScopedThreadRef) => void;
  readonly className?: string;
}) {
  return (
    <aside
      aria-label="Command center"
      className={cn(
        "flex min-h-0 flex-col gap-8 overflow-y-auto overscroll-y-contain border-l border-border/60 px-6 pb-10 pt-3",
        className,
      )}
    >
      <div className="flex items-center">
        <ExowattAgentsViewToggle />
      </div>
      <CommandCenterPulse pulse={pulse} />
      <CommandCenterInbox
        items={inbox}
        focused={focused}
        respondingKeys={respondingInboxKeys}
        onRespondToApproval={onRespondToApproval}
        onRespondToQuestion={onRespondToQuestion}
        onFocus={onFocus}
        onOpen={onOpen}
      />
      <CommandCenterSupervision
        cards={cards}
        releasingKeys={releasingHoldKeys}
        onReleaseHold={onReleaseHold}
        onFocus={onFocus}
      />
      <CommandCenterAgents cards={cards} onFocus={onFocus} onOpen={onOpen} />
      {cards.some((card) => isNeedsYouStatus(card.status)) && inbox.length === 0 ? (
        <p className="text-[11px] text-muted-foreground/60">
          A thread needs you but its request has not loaded yet; focus it to see the details.
        </p>
      ) : null}
    </aside>
  );
}
