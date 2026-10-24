/**
 * Exowatt: renders a generated-UI spec (`GenUiSpec`, a json-render style flat
 * spec) with P3's own components. Each catalog type maps to one prebuilt
 * component here; unknown input never reaches this file because
 * `parseGenUiSpec` rejects it first. Buttons run one of the named actions with
 * the user's own permissions, on click only.
 */
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type {
  EnvironmentId,
  ExowattThreadSignal,
  GenUiAction,
  GenUiElement,
  GenUiLane,
  GenUiSpec,
} from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import {
  CheckCircle2Icon,
  CircleDashedIcon,
  CircleDotIcon,
  ExternalLinkIcon,
  FileTextIcon,
  GitBranchIcon,
  LinkIcon,
  MapPinIcon,
  XCircleIcon,
} from "lucide-react";
import { Fragment, type ReactNode } from "react";

import { useThreadActions } from "../../../hooks/useThreadActions";
import { cn, newMessageId } from "../../../lib/utils";
import { useThreadShells } from "../../../state/entities";
import { exowattThreadSignalsEnvironment } from "../../../state/exowattThreadSignals";
import { useEnvironmentQuery } from "../../../state/query";
import { threadEnvironment } from "../../../state/threads";
import { useAtomCommand } from "../../../state/use-atom-command";
import { useOrchestrationCommand } from "../../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../../threadRoutes";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../ui/table";
import { toastManager } from "../../ui/toast";
import { ExowattFontAwesomeGlyph, useExowattThreadIconName } from "../ExowattThreadIcon";
import { type SectionTone, sectionTone, splitLeadingEmoji, tidyEmoji } from "./genUiText";

const LANE_BADGE = {
  green: "success",
  yellow: "warning",
  red: "error",
  neutral: "secondary",
} as const satisfies Record<GenUiLane, string>;

const LANE_BLOCK: Record<GenUiLane, string> = {
  green: "border-l-success bg-muted/70",
  yellow: "border-l-warning bg-muted/70",
  red: "border-l-error bg-muted/70",
  neutral: "border-l-border bg-muted/40",
};

const LANE_DOT: Record<GenUiLane, string> = {
  green: "bg-success",
  yellow: "bg-warning",
  red: "bg-error",
  neutral: "bg-muted-foreground/40",
};

/** A lane as a small dot, instead of an emoji. */
function LaneDot({ lane }: { readonly lane: GenUiLane | undefined }) {
  return (
    <span
      aria-hidden
      className={cn("size-1.5 shrink-0 rounded-full", LANE_DOT[lane ?? "neutral"])}
    />
  );
}

/** Small uppercase section label, used instead of a big card header. */
function SectionLabel({ children }: { readonly children: ReactNode }) {
  return (
    <div className="truncate text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
      {children}
    </div>
  );
}

const TONE_BAR: Record<SectionTone, string> = {
  green: "bg-success",
  yellow: "bg-warning",
  red: "bg-error",
  info: "bg-info",
  neutral: "bg-border",
};
const TONE_HEADER: Record<SectionTone, string> = {
  green: "bg-success/8 text-success-foreground",
  yellow: "bg-warning/10 text-warning-foreground",
  red: "bg-error/8 text-error-foreground",
  info: "bg-info/8 text-info-foreground",
  neutral: "bg-muted/40 text-muted-foreground",
};
const TONE_COUNT: Record<SectionTone, string> = {
  green: "bg-success/20 text-foreground",
  yellow: "bg-warning/25 text-foreground",
  red: "bg-error/20 text-foreground",
  info: "bg-info/20 text-foreground",
  neutral: "bg-muted text-foreground",
};

// Icon chip tints, picked per thread so a thread keeps its color everywhere.
const CHIP_TINTS = [
  "bg-info/15 text-info-foreground",
  "bg-primary/15 text-primary",
  "bg-success/15 text-success-foreground",
  "bg-error/12 text-error-foreground",
  "bg-muted text-foreground",
] as const;

function chipTint(key: string): string {
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) | 0;
  return CHIP_TINTS[Math.abs(hash) % CHIP_TINTS.length]!;
}

/** Items in a section's lists, for its header count. */
function countItems(spec: GenUiSpec, ids: ReadonlyArray<string>): number {
  let total = 0;
  for (const id of ids) {
    const element = spec.elements[id];
    if (element?.type === "ActionList") total += element.props.items.length;
    else if (element?.type === "Stack" || element?.type === "Card")
      total += countItems(spec, element.children ?? []);
  }
  return total;
}

/**
 * Summary tiles for a report: one per titled section with a list, when the
 * spec has no Metric of its own. At most four, in the spec's order.
 */
function specSummary(spec: GenUiSpec): Array<{ label: string; count: number; tone: SectionTone }> {
  const elements = Object.values(spec.elements);
  if (elements.some((element) => element.type === "Metric")) return [];
  const tiles: Array<{ label: string; count: number; tone: SectionTone }> = [];
  const visit = (id: string, depth: number) => {
    const element = spec.elements[id];
    if (!element || depth > 6) return;
    if (element.type === "Card" && element.props.title && id !== spec.root) {
      const count = countItems(spec, element.children ?? []);
      if (count > 0) {
        tiles.push({ ...sectionTone(element.props.title), count });
        return;
      }
    }
    for (const child of element.children ?? []) visit(child, depth + 1);
  };
  visit(spec.root, 0);
  return tiles.slice(0, 4);
}

function MetricTile({
  label,
  value,
  hint,
  tone,
}: {
  readonly label: string;
  readonly value: string;
  readonly hint?: string | undefined;
  readonly tone: SectionTone;
}) {
  return (
    <div className="relative flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card py-1.5 pr-3 pl-4">
      <span aria-hidden className={cn("absolute inset-y-0 left-0 w-1", TONE_BAR[tone])} />
      <span className="text-lg leading-6 font-semibold tabular-nums">{value}</span>
      <span className="truncate text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {tidyEmoji(label, false)}
      </span>
      {hint ? <span className="truncate text-xs text-muted-foreground">{hint}</span> : null}
    </div>
  );
}

type ActionItem = Extract<GenUiElement, { type: "ActionList" }>["props"]["items"][number];

/** P3's own icon for a thread, for rows whose title has no emoji. */
function ThreadGlyph({ thread }: { readonly thread: EnvironmentThreadShell }) {
  const icon = useExowattThreadIconName(thread.environmentId, thread.id, thread.title);
  return <ExowattFontAwesomeGlyph icon={icon} className="size-3.5" />;
}

/** One row: icon chip, title, muted detail, compact actions on the right. */
function ActionRow({
  item,
  run,
  environmentId,
  thread,
}: {
  readonly item: ActionItem;
  readonly run: Runner;
  readonly environmentId: EnvironmentId | null;
  readonly thread: EnvironmentThreadShell | null;
}) {
  const { emoji, rest } = splitLeadingEmoji(item.title);
  const open = item.threadId
    ? () => run({ label: "Open", action: "open_thread", threadId: item.threadId })
    : null;
  return (
    <li className="group flex h-8 min-w-0 items-center gap-2.5 rounded-md px-1.5 hover:bg-accent/60">
      <span
        aria-hidden
        className={cn(
          "grid size-6 shrink-0 place-items-center rounded-md text-sm leading-none",
          chipTint(item.threadId ?? rest),
        )}
      >
        {emoji ??
          (thread && environmentId ? (
            <ThreadGlyph thread={thread} />
          ) : (
            <span className="text-xs font-semibold">{rest.slice(0, 1).toUpperCase()}</span>
          ))}
      </span>
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        {open ? (
          <button
            type="button"
            onClick={open}
            className="max-w-full shrink-0 truncate text-left text-sm font-medium hover:underline"
          >
            {rest}
          </button>
        ) : (
          <span className="max-w-full shrink-0 truncate text-sm font-medium">{rest}</span>
        )}
        {item.detail ? (
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {tidyEmoji(item.detail, false)}
          </span>
        ) : null}
      </span>
      {item.actions ? <ActionButtons actions={item.actions} run={run} /> : null}
    </li>
  );
}

type Runner = (action: GenUiAction) => void;

/** Runs a spec's named actions against the given environment. */
function useGenUiActions(environmentId: EnvironmentId | null): {
  run: Runner;
  findThread: (threadId: string | undefined) => EnvironmentThreadShell | null;
} {
  const router = useRouter();
  const shells = useThreadShells();
  const { settleThread } = useThreadActions();
  const ack = useAtomCommand(exowattThreadSignalsEnvironment.ack, { reportFailure: false });
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });

  const findThread = (threadId: string | undefined) =>
    threadId === undefined
      ? null
      : (shells.find(
          (shell) =>
            shell.id === threadId &&
            shell.deletedAt === null &&
            (environmentId === null || shell.environmentId === environmentId),
        ) ?? null);

  const run: Runner = (action) => {
    const thread = findThread(action.threadId);
    const ref = thread ? { environmentId: thread.environmentId, threadId: thread.id } : null;
    const missing = () =>
      toastManager.add({ type: "error", title: "That thread is not on this server" });
    switch (action.action) {
      case "open_url":
        if (action.url) window.open(action.url, "_blank", "noopener,noreferrer");
        return;
      case "open_thread":
        if (!ref) return missing();
        void router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(ref),
        });
        return;
      case "settle_thread":
        if (!ref) return missing();
        void settleThread(ref).then((result) => {
          if (result._tag === "Success") {
            void ack({ environmentId: ref.environmentId, input: { threadId: ref.threadId } });
          }
        });
        return;
      case "ack_signal":
        if (environmentId && action.signalId) {
          void ack({ environmentId, input: { ids: [action.signalId] } });
        }
        return;
      case "send_message":
        if (!ref || !thread || !action.text) return missing();
        void startTurn({
          environmentId: ref.environmentId,
          input: {
            threadId: ref.threadId,
            message: {
              messageId: newMessageId(),
              role: "user",
              text: action.text,
              attachments: [],
            },
            runtimeMode: thread.runtimeMode,
            interactionMode: thread.interactionMode,
            dispatchMode: "queue",
          },
        }).then((result) =>
          toastManager.add(
            result._tag === "Success"
              ? { type: "success", title: `Sent to ${thread.title}` }
              : { type: "error", title: "Message not sent" },
          ),
        );
        return;
    }
  };
  return { run, findThread };
}

function ActionButtons({
  actions,
  run,
}: {
  readonly actions: ReadonlyArray<GenUiAction>;
  readonly run: Runner;
}) {
  return (
    <div className="flex shrink-0 flex-wrap gap-1">
      {actions.map((action) => (
        <Button
          key={`${action.action}:${action.label}`}
          size="xs"
          variant={action.primary ? "default" : "outline"}
          onClick={() => run(action)}
        >
          {action.label}
        </Button>
      ))}
    </div>
  );
}

const minutes = (hhmm: string) => {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

// About 18px per half hour: a full day of blocks fits beside the board.
const HOUR_PX = 36;

/** The visible hour range: the spec's, else cropped to the blocks themselves. */
function scheduleHours(props: Extract<GenUiElement, { type: "Schedule" }>["props"]) {
  let first = 24;
  let last = 0;
  for (const day of props.days) {
    for (const block of day.blocks) {
      first = Math.min(first, Math.floor(minutes(block.start) / 60));
      last = Math.max(last, Math.ceil(minutes(block.end) / 60));
    }
  }
  if (first > last) [first, last] = [9, 17];
  const startHour = props.startHour ?? first;
  return { startHour, endHour: Math.max(startHour + 1, props.endHour ?? last) };
}

function ScheduleView({
  props,
  run,
}: {
  readonly props: Extract<GenUiElement, { type: "Schedule" }>["props"];
  readonly run: Runner;
}) {
  const { startHour, endHour } = scheduleHours(props);
  const hours = Array.from({ length: endHour - startHour }, (_, i) => startHour + i);
  const height = hours.length * HOUR_PX;
  return (
    <div className="flex flex-col gap-1.5">
      {props.title ? <SectionLabel>{props.title}</SectionLabel> : null}
      <div className="flex min-w-0 overflow-x-auto rounded-md border border-border">
        <div
          className="relative w-8 shrink-0 border-r border-border pt-5"
          style={{ height: height + 20 }}
        >
          {hours.map((hour, i) => (
            <span
              key={hour}
              className="absolute right-1 text-2xs text-muted-foreground tabular-nums"
              style={{ top: 20 + i * HOUR_PX - 6 }}
            >
              {hour}
            </span>
          ))}
        </div>
        {props.days.map((day) => (
          <div key={day.label} className="min-w-28 flex-1 border-r border-border last:border-r-0">
            <div className="h-5 truncate border-b border-border px-1.5 text-2xs leading-5 font-semibold tracking-wide text-muted-foreground uppercase">
              {day.label}
            </div>
            <div className="relative" style={{ height }}>
              {hours.map((hour, i) => (
                <div
                  key={hour}
                  className="absolute inset-x-0 border-t border-border/50"
                  style={{ top: i * HOUR_PX }}
                />
              ))}
              {day.blocks.map((block) => {
                const top = ((minutes(block.start) - startHour * 60) / 60) * HOUR_PX;
                const blockHeight = Math.max(
                  16,
                  ((minutes(block.end) - minutes(block.start)) / 60) * HOUR_PX - 2,
                );
                const action: GenUiAction | null = block.threadId
                  ? { label: "Open", action: "open_thread", threadId: block.threadId }
                  : block.url
                    ? { label: "Open", action: "open_url", url: block.url }
                    : null;
                return (
                  <button
                    key={`${block.start}:${block.title}`}
                    type="button"
                    disabled={action === null}
                    onClick={() => action && run(action)}
                    className={cn(
                      "absolute inset-x-0.5 overflow-hidden rounded-sm border-l-2 px-1 py-px text-left text-xs leading-tight",
                      LANE_BLOCK[block.lane ?? "neutral"],
                    )}
                    style={{ top, height: blockHeight }}
                  >
                    <div className="truncate font-medium">{tidyEmoji(block.title)}</div>
                    {blockHeight >= 28 ? (
                      <div className="truncate text-2xs text-muted-foreground">
                        {block.start}–{block.end}
                        {block.detail ? ` · ${tidyEmoji(block.detail, false)}` : ""}
                      </div>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

const STEP_ICON = {
  done: <CheckCircle2Icon className="size-4 text-success" />,
  active: <CircleDotIcon className="size-4 text-warning" />,
  todo: <CircleDashedIcon className="size-4 text-muted-foreground" />,
  failed: <XCircleIcon className="size-4 text-error" />,
};

const LINK_ICON = {
  map: MapPinIcon,
  link: LinkIcon,
  pr: GitBranchIcon,
  doc: FileTextIcon,
};

function SignalsView({
  environmentId,
  props,
  run,
  findThread,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly props: Extract<GenUiElement, { type: "Signals" }>["props"];
  readonly run: Runner;
  readonly findThread: (threadId: string | undefined) => EnvironmentThreadShell | null;
}) {
  const query = useEnvironmentQuery(
    environmentId ? exowattThreadSignalsEnvironment.signals({ environmentId, input: {} }) : null,
  );
  const threadIds = props.threadIds ? new Set(props.threadIds) : null;
  const signals = (query.data?.signals ?? []).filter(
    (signal: ExowattThreadSignal) =>
      signal.lane !== "ui" &&
      (props.lane === undefined || signal.lane === props.lane) &&
      (threadIds === null || threadIds.has(signal.threadId)),
  );
  if (signals.length === 0) {
    return <p className="text-xs text-muted-foreground">Nothing open.</p>;
  }
  return (
    <ul className="flex flex-col">
      {signals.map((signal) => (
        <li key={signal.id} className="flex h-7 min-w-0 items-center gap-2 text-sm">
          <LaneDot lane={signal.lane as GenUiLane} />
          <span className="min-w-0 flex-1 truncate">
            {tidyEmoji(signal.title, false)}
            <span className="text-xs text-muted-foreground">
              {" "}
              · {findThread(signal.threadId)?.title ?? "thread"}
            </span>
          </span>
          <ActionButtons
            run={run}
            actions={[
              { label: "Open", action: "open_thread", threadId: signal.threadId },
              { label: "Done", action: "ack_signal", signalId: signal.id },
            ]}
          />
        </li>
      ))}
    </ul>
  );
}

export function GenUiView({
  spec,
  environmentId,
}: {
  readonly spec: GenUiSpec;
  readonly environmentId: EnvironmentId | null;
}) {
  const { run, findThread } = useGenUiActions(environmentId);

  const render = (id: string, depth = 0): ReactNode => {
    const element = spec.elements[id];
    if (!element) return null;
    const children = (element.children ?? []).map((child) => (
      <Fragment key={child}>{render(child, depth + 1)}</Fragment>
    ));
    switch (element.type) {
      case "Stack":
        return (
          <div
            className={cn(
              "min-w-0 gap-2",
              // Rows are an even grid: equal columns, equal-height cards per row.
              element.props.direction === "row"
                ? cn(
                    "grid grid-cols-1 items-stretch @xl:grid-cols-2",
                    (element.children ?? []).length >= 3 && "@5xl:grid-cols-3",
                  )
                : "flex flex-col",
            )}
          >
            {children}
          </div>
        );
      case "Card": {
        const section = element.props.title ? sectionTone(element.props.title) : null;
        const description = element.props.description ? (
          <p className="text-xs text-muted-foreground">{element.props.description}</p>
        ) : null;
        // The panel already frames the root, so it gets no frame of its own.
        if (depth === 0 || section === null) {
          return (
            <div className="flex min-w-0 flex-col gap-2">
              {section ? <SectionLabel>{section.label}</SectionLabel> : null}
              {description}
              {children}
            </div>
          );
        }
        const count = countItems(spec, element.children ?? []);
        return (
          <section className="flex h-full min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card">
            {/* The section's lane shows once, as a solid bar and a tinted header. */}
            <div aria-hidden className={cn("h-1 shrink-0", TONE_BAR[section.tone])} />
            <header
              className={cn(
                "flex h-8 shrink-0 items-center gap-2 border-b border-border px-3",
                TONE_HEADER[section.tone],
              )}
            >
              <h4 className="min-w-0 flex-1 truncate text-xs font-semibold tracking-wide uppercase">
                {section.label}
              </h4>
              {count > 0 ? (
                <span
                  className={cn(
                    "rounded-full px-1.5 text-2xs leading-4 font-semibold tabular-nums",
                    TONE_COUNT[section.tone],
                  )}
                >
                  {count}
                </span>
              ) : null}
            </header>
            <div className="flex min-w-0 flex-1 flex-col gap-2 p-1.5">
              {description}
              {children}
            </div>
          </section>
        );
      }
      case "Heading":
        return <SectionLabel>{tidyEmoji(element.props.text)}</SectionLabel>;
      case "Text":
        return (
          <p
            className={cn(
              "text-sm whitespace-pre-wrap",
              element.props.muted && "text-muted-foreground",
            )}
          >
            {element.props.content
              .split("\n")
              .map((line) => tidyEmoji(line))
              .join("\n")}
          </p>
        );
      case "Badge":
        return (
          <Badge variant={LANE_BADGE[element.props.lane ?? "neutral"]}>{element.props.label}</Badge>
        );
      case "Metric":
        return (
          <MetricTile
            label={element.props.label}
            value={element.props.value}
            hint={element.props.hint}
            tone={sectionTone(element.props.label).tone}
          />
        );
      case "Table":
        return (
          <Table>
            <TableHeader>
              <TableRow>
                {element.props.columns.map((column) => (
                  <TableHead key={column.key}>{column.label}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {element.props.rows.map((row, index) => (
                // Rows have no identity of their own; their order is the spec's.
                // oxlint-disable-next-line react/no-array-index-key
                <TableRow key={index}>
                  {element.props.columns.map((column) => (
                    <TableCell key={column.key}>
                      {tidyEmoji(String(row[column.key] ?? ""))}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        );
      case "Schedule":
        return <ScheduleView props={element.props} run={run} />;
      case "ActionList":
        return (
          <ul className="flex min-w-0 flex-col">
            {element.props.items.map((item) => (
              <ActionRow
                key={item.title}
                item={item}
                run={run}
                environmentId={environmentId}
                thread={findThread(item.threadId)}
              />
            ))}
          </ul>
        );
      case "Choice": {
        const { pick, runnerUp } = element.props;
        return (
          <div className="flex min-w-0 flex-col gap-1.5 rounded-md border border-border bg-card p-2.5">
            <SectionLabel>{tidyEmoji(element.props.question, false)}</SectionLabel>
            <div className="flex min-w-0 gap-2.5">
              {pick.imageUrl ? (
                <img
                  src={pick.imageUrl}
                  alt=""
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className="size-16 shrink-0 rounded-md object-cover"
                />
              ) : null}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <Badge variant="success">Pick</Badge>
                  <span className="truncate">{tidyEmoji(pick.title, false)}</span>
                  {pick.price ? (
                    <span className="text-xs font-normal text-muted-foreground">{pick.price}</span>
                  ) : null}
                </div>
                <p className="mt-0.5 text-sm">{tidyEmoji(pick.why)}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="xs" onClick={() => run(element.props.confirm)}>
                {element.props.confirm.label}
              </Button>
              {pick.url ? (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => run({ label: "Open", action: "open_url", url: pick.url })}
                >
                  <ExternalLinkIcon />
                  Details
                </Button>
              ) : null}
              {runnerUp ? (
                <span className="text-xs text-muted-foreground">
                  Runner-up: {runnerUp.title}
                  {runnerUp.why ? ` (${runnerUp.why})` : ""}
                </span>
              ) : null}
            </div>
          </div>
        );
      }
      case "Timeline":
        return (
          <ol className="flex flex-col gap-0.5">
            {element.props.steps.map((step) => (
              <li key={step.title} className="flex min-h-6 items-center gap-2 text-sm">
                <span>{STEP_ICON[step.status]}</span>
                <span className="min-w-0 flex-1">
                  {tidyEmoji(step.title)}
                  {step.detail ? (
                    <span className="text-xs text-muted-foreground"> · {step.detail}</span>
                  ) : null}
                </span>
                {step.at ? <span className="text-xs text-muted-foreground">{step.at}</span> : null}
              </li>
            ))}
          </ol>
        );
      case "LinkCard": {
        const Icon = LINK_ICON[element.props.kind ?? "link"];
        return (
          <button
            type="button"
            onClick={() => run({ label: "Open", action: "open_url", url: element.props.url })}
            className="flex min-w-0 items-center gap-2 rounded-md border border-border bg-card px-2.5 py-1.5 text-left hover:bg-accent"
          >
            <Icon className="size-5 shrink-0 text-muted-foreground" />
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">{element.props.title}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {element.props.subtitle ?? new URL(element.props.url).host}
              </span>
            </span>
          </button>
        );
      }
      case "ImageTiles":
        return (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {element.props.images.map((image) => (
              <button
                key={image.url}
                type="button"
                disabled={!image.href}
                onClick={() =>
                  image.href && run({ label: "Open", action: "open_url", url: image.href })
                }
                className="flex flex-col gap-1 text-left"
              >
                <img
                  src={image.url}
                  alt={image.caption ?? ""}
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className="aspect-video w-full rounded-md bg-muted object-cover"
                />
                {image.caption ? (
                  <span className="truncate text-xs text-muted-foreground">{image.caption}</span>
                ) : null}
              </button>
            ))}
          </div>
        );
      case "Signals":
        return (
          <SignalsView
            environmentId={environmentId}
            props={element.props}
            run={run}
            findThread={findThread}
          />
        );
    }
  };

  const summary = specSummary(spec);
  return (
    <div className="@container flex min-w-0 flex-col gap-2">
      {summary.length >= 2 ? (
        <div className="grid grid-cols-2 gap-2 @xl:grid-cols-4">
          {summary.map((tile) => (
            <MetricTile
              key={tile.label}
              label={tile.label}
              value={String(tile.count)}
              tone={tile.tone}
            />
          ))}
        </div>
      ) : null}
      {render(spec.root)}
    </div>
  );
}
