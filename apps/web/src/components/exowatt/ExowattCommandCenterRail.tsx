import type { ProviderApprovalDecision, ScopedThreadRef } from "@t3tools/contracts";
import { memo, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import {
  commandCenterApprovalOptions,
  commandCenterInlineQuestion,
  formatAge,
  isNeedsYouStatus,
  type ExowattCommandCenterAgentCard,
  type ExowattCommandCenterInboxItem,
  type ExowattCommandCenterPulse,
  type ExowattCommandCenterSubagentRow,
  type ExowattCommandCenterThreadStatus,
} from "../../state/exowattCommandCenter.logic";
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
  const settledNames = card.settledSubagents.map((row) => row.title).join(", ");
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
        <span className="ms-auto shrink-0">{card.harnessLabel}</span>
      </p>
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

export function ExowattCommandCenterRail({
  pulse,
  inbox,
  cards,
  focused,
  respondingInboxKeys,
  onRespondToApproval,
  onRespondToQuestion,
  onFocus,
  onOpen,
  className,
}: {
  readonly pulse: ExowattCommandCenterPulse;
  readonly inbox: ReadonlyArray<ExowattCommandCenterInboxItem>;
  readonly cards: ReadonlyArray<ExowattCommandCenterAgentCard>;
  readonly focused: ScopedThreadRef | null;
  readonly respondingInboxKeys: ReadonlySet<string>;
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
      <CommandCenterAgents cards={cards} onFocus={onFocus} onOpen={onOpen} />
      {cards.some((card) => isNeedsYouStatus(card.status)) && inbox.length === 0 ? (
        <p className="text-[11px] text-muted-foreground/60">
          A thread needs you but its request has not loaded yet; focus it to see the details.
        </p>
      ) : null}
    </aside>
  );
}
