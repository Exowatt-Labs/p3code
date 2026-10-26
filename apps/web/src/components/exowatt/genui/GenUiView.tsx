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
  GenUiRowItem,
  GenUiRows,
  GenUiSpec,
} from "@t3tools/contracts";
import { parseGenUiSpec } from "@t3tools/contracts";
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
import { Fragment, type ReactNode, useState } from "react";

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
import { type SectionTone, sectionTone, tidyEmoji } from "./genUiText";
import { type GenUiBindContext, metricValue, resolveRows } from "./genUiBind";
import { type GenUiRunner, PUSH_TEXT, RESTART_TEXT, ThreadPeek, ThreadRow } from "./GenUiThreadRow";
import {
  AccordionView,
  CalloutView,
  ChartView,
  CodeView,
  FormView,
  GalleryView,
  GaugeView,
  HtmlView,
  KanbanView,
  MapView,
  MetricTile,
  PersonView,
  ProgressView,
  TabsView,
  SectionHeader,
  WidgetLabel,
} from "./GenUiWidgets";

const LANE_BADGE = {
  green: "success",
  yellow: "warning",
  red: "error",
  info: "info",
  neutral: "secondary",
} as const satisfies Record<GenUiLane, string>;

const SectionLabel = WidgetLabel;

const rowThreadId = (item: {
  readonly threadId?: string | undefined;
  readonly actions?: ReadonlyArray<GenUiAction> | undefined;
}) => item.threadId ?? item.actions?.find((action) => action.threadId)?.threadId;

/** Items in a section's lists, for its header count. */
function countItems(spec: GenUiSpec, ids: ReadonlyArray<string>, bind: GenUiBindContext): number {
  let total = 0;
  for (const id of ids) {
    const element = spec.elements[id];
    if (element?.type === "ActionList") total += resolveRows(element.props.items, bind).length;
    else if (element?.type === "Kanban")
      for (const lane of element.props.lanes) total += resolveRows(lane.items, bind).length;
    else if (element?.children) total += countItems(spec, element.children, bind);
  }
  return total;
}

const toneLane = (tone: SectionTone): GenUiLane => tone;

// KPI tiles stay in one row from a modest width up.
const KPI_COLS: Record<number, string> = {
  2: "grid-cols-2",
  3: "grid-cols-2 @md:grid-cols-3",
  4: "grid-cols-2 @md:grid-cols-4",
  5: "grid-cols-3 @xl:grid-cols-5",
  6: "grid-cols-3 @2xl:grid-cols-6",
};

// Grid columns by container width, so a 4-column grid still reads in a narrow panel.
const GRID_COLS: Record<number, string> = {
  1: "grid-cols-1",
  2: "grid-cols-1 @lg:grid-cols-2",
  3: "grid-cols-1 @lg:grid-cols-2 @4xl:grid-cols-3",
  4: "grid-cols-2 @2xl:grid-cols-4",
  5: "grid-cols-2 @3xl:grid-cols-3 @6xl:grid-cols-5",
  6: "grid-cols-2 @3xl:grid-cols-3 @6xl:grid-cols-6",
};

/** Rows a section shows before folding the rest behind "Show N more". */
const ROW_LIMIT = 5;

type Runner = GenUiRunner;

/** Runs a spec's named actions against the given environment. */
function useGenUiActions(
  environmentId: EnvironmentId | null,
  onPeek: (threadId: string, reply: boolean) => void,
): {
  run: Runner;
  findThread: (threadId: string | undefined) => EnvironmentThreadShell | null;
  send: (thread: EnvironmentThreadShell, text: string) => Promise<boolean>;
} {
  const router = useRouter();
  const shells = useThreadShells();
  const { settleThread, snoozeThread } = useThreadActions();
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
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

  /** Queues a user message on the thread, like t3_thread_send. */
  const send = async (thread: EnvironmentThreadShell, text: string) => {
    const result = await startTurn({
      environmentId: thread.environmentId,
      input: {
        threadId: thread.id,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        dispatchMode: "queue",
      },
    });
    const sent = result._tag === "Success";
    toastManager.add(
      sent
        ? { type: "success", title: `Sent to ${thread.title}` }
        : { type: "error", title: "Message not sent" },
    );
    return sent;
  };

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
        if (!thread || !action.text) return missing();
        void send(thread, action.text);
        return;
      case "push_thread":
        if (!thread) return missing();
        void send(thread, action.text ?? PUSH_TEXT);
        return;
      case "say_yes":
        if (!thread) return missing();
        void send(thread, action.text ?? "Yes");
        return;
      case "restart_thread":
        if (!ref || !thread) return missing();
        void (async () => {
          if (
            thread.latestRun &&
            ["preparing", "queued", "starting", "running"].includes(thread.latestRun.status)
          ) {
            await interruptTurn({
              environmentId: ref.environmentId,
              input: { threadId: ref.threadId },
            });
          }
          await send(thread, action.text ?? RESTART_TEXT);
        })();
        return;
      case "quick_prompt":
        if (!thread) return missing();
        onPeek(thread.id, true);
        return;
      case "snooze_thread":
        if (!ref) return missing();
        void snoozeThread(ref, new Date(Date.now() + 3 * 3_600_000).toISOString()).then((result) =>
          toastManager.add(
            result._tag === "Success"
              ? { type: "success", title: "Snoozed for 3 hours" }
              : { type: "error", title: "Could not snooze that thread" },
          ),
        );
        return;
      case "interrupt_thread":
        if (!ref) return missing();
        void interruptTurn({
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId },
        }).then((result) =>
          toastManager.add(
            result._tag === "Success"
              ? { type: "success", title: "Interrupted" }
              : { type: "error", title: "Could not interrupt that thread" },
          ),
        );
        return;
    }
  };
  return { run, findThread, send };
}

const minutes = (hhmm: string) => {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

// About 18px per half hour: a full day of blocks fits beside the board.
const HOUR_PX = 36;

/** The visible hour range: the spec's, else cropped to the blocks themselves. */
function scheduleHours(props: ScheduleProps) {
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

type ScheduleProps = Extract<GenUiElement, { type: "Schedule" }>["props"];

function ScheduleView({ props, run }: { readonly props: ScheduleProps; readonly run: Runner }) {
  const { startHour, endHour } = scheduleHours(props);
  const hours = Array.from({ length: endHour - startHour }, (_, i) => startHour + i);
  const height = hours.length * HOUR_PX;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {props.title ? <SectionLabel>{props.title}</SectionLabel> : null}
      <div className="gu-card flex min-w-0 overflow-x-auto rounded-xl">
        <div className="relative w-9 shrink-0 pt-7" style={{ height: height + 28 }}>
          {hours.map((hour, i) => (
            <span
              key={hour}
              className="absolute right-1.5 text-2xs text-muted-foreground tabular-nums"
              style={{ top: 28 + i * HOUR_PX - 6 }}
            >
              {hour}
            </span>
          ))}
        </div>
        {props.days.map((day) => (
          <div key={day.label} className="gu-line min-w-28 flex-1 border-l">
            <div className="gu-line h-7 truncate border-b px-2 text-2xs leading-7 font-semibold tracking-wider text-muted-foreground uppercase">
              {day.label}
            </div>
            <div className="relative" style={{ height }}>
              {hours.map((hour, i) => (
                <div
                  key={hour}
                  className="gu-line-faint absolute inset-x-0 border-t"
                  style={{ top: i * HOUR_PX }}
                />
              ))}
              {day.blocks.map((block) => {
                const top = ((minutes(block.start) - startHour * 60) / 60) * HOUR_PX;
                const blockHeight = Math.max(
                  18,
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
                    data-tone={block.lane ?? "info"}
                    className="gu-band absolute inset-x-1 overflow-hidden rounded-md py-0.5 pr-1 pl-2 text-left text-xs leading-tight"
                    style={{ top: top + 1, height: blockHeight }}
                  >
                    <span aria-hidden className="gu-tone-bg absolute inset-y-0 left-0 w-[3px]" />
                    <div className="truncate font-medium">{tidyEmoji(block.title)}</div>
                    {blockHeight >= 30 ? (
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

/** A list of thread rows; past ROW_LIMIT the rest fold behind one button. */
function RowList({
  rows,
  row,
}: {
  readonly rows: ReadonlyArray<GenUiRowItem>;
  /** Everything a ThreadRow needs besides its item. */
  readonly row: Omit<Parameters<typeof ThreadRow>[0], "item" | "thread" | "signal"> & {
    readonly findThread: (threadId: string | undefined) => EnvironmentThreadShell | null;
    readonly latestSignal: (threadId: string | undefined) => ExowattThreadSignal | null;
  };
}) {
  const [all, setAll] = useState(false);
  if (rows.length === 0) {
    return <p className="px-2 py-1.5 text-xs text-muted-foreground">Nothing open.</p>;
  }
  const shown = all ? rows : rows.slice(0, ROW_LIMIT);
  return (
    <ul className="gu-divide flex min-w-0 flex-1 flex-col divide-y">
      {shown.map((item) => (
        <ThreadRow
          key={`${item.threadId ?? ""}:${item.title}`}
          item={item}
          run={row.run}
          thread={row.findThread(item.threadId)}
          signal={row.latestSignal(item.threadId)}
          onPeek={row.onPeek}
        />
      ))}
      {rows.length > ROW_LIMIT ? (
        <li>
          <button
            type="button"
            onClick={() => setAll(!all)}
            className="gu-hover h-7 w-full rounded-md px-2 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            {all ? "Show less" : `Show ${rows.length - ROW_LIMIT} more`}
          </button>
        </li>
      ) : null}
      {/* Takes only the height an equal-height neighbour leaves over, else none. */}
      <li
        aria-hidden
        className="flex min-h-0 flex-1 basis-0 overflow-hidden px-2 pt-2 text-xs text-muted-foreground/70"
      >
        {rows.length <= 3 ? "Nothing else waiting" : null}
      </li>
    </ul>
  );
}

/** Parses a stored panel (unknown on the wire) and renders it, or nothing. */
export function GenUiPanel({
  ui,
  environmentId,
}: {
  readonly ui: unknown;
  readonly environmentId: EnvironmentId | null;
}) {
  const parsed = parseGenUiSpec(ui);
  if ("error" in parsed) {
    return (
      <p className="text-xs text-muted-foreground">
        This view uses components this P3 version does not know. Update P3 to see it.
      </p>
    );
  }
  return <GenUiView spec={parsed.spec} environmentId={environmentId} />;
}

export function GenUiView({
  spec,
  environmentId,
}: {
  readonly spec: GenUiSpec;
  readonly environmentId: EnvironmentId | null;
}) {
  const [peek, setPeek] = useState<{ threadId: string; reply: boolean } | null>(null);
  const { run, findThread, send } = useGenUiActions(environmentId, (threadId, reply) =>
    setPeek({ threadId, reply }),
  );
  const signalsQuery = useEnvironmentQuery(
    environmentId ? exowattThreadSignalsEnvironment.signals({ environmentId, input: {} }) : null,
  );
  const openSignals = (signalsQuery.data?.signals ?? []).filter((signal) => signal.lane !== "ui");
  const bind: GenUiBindContext = { findThread, signals: openSignals };
  const latestSignal = (threadId: string | undefined) =>
    threadId === undefined
      ? null
      : (openSignals.findLast((signal) => signal.threadId === threadId) ?? null);
  const openPeek = (threadId: string, reply = false) => setPeek({ threadId, reply });

  const rowsOf = (rows: GenUiRows) =>
    resolveRows(rows, bind).map((item) => ({ ...item, threadId: rowThreadId(item) }));
  const row = { run, findThread, latestSignal, onPeek: openPeek };

  const render = (id: string, depth = 0): ReactNode => {
    const element = spec.elements[id];
    if (!element) return null;
    const kids = (element.children ?? []).map((child) => (
      <Fragment key={child}>{render(child, depth + 1)}</Fragment>
    ));
    switch (element.type) {
      case "Stack": {
        const childIds = element.children ?? [];
        // A row of bare Metrics is a stat strip, so it stays one line instead of wrapping like cards.
        if (
          element.props.direction === "row" &&
          childIds.length > 1 &&
          childIds.every((child) => spec.elements[child]?.type === "Metric")
        ) {
          return (
            <div
              className={cn(
                "gu-line grid min-w-0 items-end gap-x-8 gap-y-3 border-b pb-3",
                KPI_COLS[Math.min(6, childIds.length)],
              )}
            >
              {kids}
            </div>
          );
        }
        return (
          <div
            className={cn(
              "min-w-0 gap-x-8 gap-y-6",
              // Rows are an even grid: equal columns, equal-height cards per row.
              element.props.direction === "row"
                ? cn(
                    "gu-grid grid grid-cols-1 items-stretch @xl:grid-cols-2",
                    kids.length >= 3 && "@5xl:grid-cols-3",
                  )
                : "flex flex-col",
            )}
          >
            {kids}
          </div>
        );
      }
      case "Grid":
        return (
          <div
            data-cols={element.props.cols ?? Math.min(3, Math.max(1, kids.length))}
            className={cn(
              "gu-grid grid min-w-0 items-stretch gap-x-8 gap-y-6",
              GRID_COLS[element.props.cols ?? Math.min(3, Math.max(1, kids.length))],
            )}
          >
            {kids}
          </div>
        );
      case "Tabs":
        return <TabsView tabs={element.props.tabs} panels={kids} />;
      case "Accordion":
        return <AccordionView items={element.props.items} panels={kids} />;
      case "Card": {
        const section = element.props.title ? sectionTone(element.props.title) : null;
        const description = element.props.description ? (
          <p className="px-1.5 text-xs text-muted-foreground">{element.props.description}</p>
        ) : null;
        // The panel already frames the root, so it gets no frame of its own.
        if (depth === 0) {
          return (
            <div className="flex min-w-0 flex-col gap-2.5">
              {section ? (
                <h3 className="text-base leading-6 font-semibold">{section.label}</h3>
              ) : null}
              {description}
              {kids}
            </div>
          );
        }
        if (section === null) {
          return (
            <div className="flex h-full min-w-0 flex-col gap-2">
              {description}
              {kids}
            </div>
          );
        }
        const count = countItems(spec, element.children ?? [], bind);
        return (
          <section className="flex h-full min-w-0 flex-col">
            <SectionHeader tone={section.tone} title={section.label} count={count} />
            <div className="flex min-w-0 flex-1 flex-col gap-2 pt-1">
              {description}
              {kids}
            </div>
          </section>
        );
      }
      case "Heading":
        return (
          <h3 className="truncate text-base leading-6 font-semibold">
            {tidyEmoji(element.props.text)}
          </h3>
        );
      case "Text":
        return (
          <p
            className={cn(
              "text-sm leading-5 whitespace-pre-wrap",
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
          <Badge variant={LANE_BADGE[element.props.lane ?? "neutral"]} className="w-fit">
            {element.props.label}
          </Badge>
        );
      case "Metric":
        return (
          <MetricTile
            {...element.props}
            value={metricValue(element.props.value, openSignals)}
            lane={element.props.lane ?? toneLane(sectionTone(element.props.label).tone)}
          />
        );
      case "Kpis":
        return (
          <div
            className={cn(
              // A stat strip: plain numbers in a row, a hairline under them.
              "gu-line grid min-w-0 items-end gap-x-8 gap-y-3 border-b pb-3",
              KPI_COLS[Math.max(2, element.props.items.length)],
            )}
          >
            {element.props.items.map((item) => (
              <MetricTile
                key={item.label}
                {...item}
                value={metricValue(item.value, openSignals)}
                lane={item.lane ?? toneLane(sectionTone(item.label).tone)}
              />
            ))}
          </div>
        );
      case "Progress":
        return <ProgressView props={element.props} />;
      case "Gauge":
        return <GaugeView props={element.props} />;
      case "Chart":
        return <ChartView props={element.props} />;
      case "Table":
        return (
          <div className="gu-card min-w-0 overflow-hidden rounded-xl">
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
          </div>
        );
      case "Schedule":
      case "Calendar":
        return <ScheduleView props={element.props} run={run} />;
      case "ActionList":
        return <RowList rows={rowsOf(element.props.items)} row={row} />;
      case "Kanban":
        return (
          <KanbanView
            lanes={element.props.lanes.map((lane) => ({ ...lane, items: rowsOf(lane.items) }))}
            onOpen={openPeek}
            run={run}
            findThread={findThread}
          />
        );
      case "Choice": {
        const { pick, runnerUp } = element.props;
        return (
          <div className="gu-card flex min-w-0 flex-col gap-2 rounded-xl p-3">
            <SectionLabel>{tidyEmoji(element.props.question, false)}</SectionLabel>
            <div className="flex min-w-0 gap-3">
              {pick.imageUrl ? (
                <img
                  src={pick.imageUrl}
                  alt=""
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className="size-16 shrink-0 rounded-lg object-cover"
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
                <p className="mt-0.5 text-sm leading-5">{tidyEmoji(pick.why)}</p>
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
          <ol className="flex flex-col gap-0.5 px-1">
            {element.props.steps.map((step) => (
              <li key={step.title} className="flex min-h-7 items-center gap-2.5 text-sm">
                <span>{STEP_ICON[step.status]}</span>
                <span className="min-w-0 flex-1">
                  {tidyEmoji(step.title)}
                  {step.detail ? (
                    <span className="text-xs text-muted-foreground"> · {step.detail}</span>
                  ) : null}
                </span>
                {step.at ? (
                  <span className="text-xs text-muted-foreground tabular-nums">{step.at}</span>
                ) : null}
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
            className="gu-card gu-hover flex min-w-0 items-center gap-3 rounded-xl px-3 py-2.5 text-left"
          >
            <span className="gu-raised grid size-8 shrink-0 place-items-center rounded-lg">
              <Icon className="size-4 text-muted-foreground" />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">{element.props.title}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {element.props.subtitle ?? new URL(element.props.url).host}
              </span>
            </span>
          </button>
        );
      }
      case "Map":
        return <MapView props={element.props} run={run} />;
      case "ImageTiles":
        return <GalleryView images={element.props.images} run={run} />;
      case "Gallery":
        return (
          <GalleryView images={element.props.images} layout={element.props.layout} run={run} />
        );
      case "Form": {
        const { threadId } = element.props;
        return (
          <FormView
            props={element.props}
            onSubmit={async (text) => {
              const thread = findThread(threadId);
              if (!thread) {
                toastManager.add({ type: "error", title: "That thread is not on this server" });
                return false;
              }
              return send(thread, text);
            }}
          />
        );
      }
      case "Callout":
        return <CalloutView props={element.props} run={run} />;
      case "Person":
        return <PersonView props={element.props} run={run} />;
      case "Code":
        return <CodeView props={element.props} />;
      case "Html":
        return <HtmlView props={element.props} />;
      case "Signals":
        return (
          <RowList
            rows={rowsOf({
              $signals: {
                ...(element.props.lane ? { lane: element.props.lane } : {}),
                ...(element.props.threadIds ? { threadIds: element.props.threadIds } : {}),
              },
            })}
            row={row}
          />
        );
    }
  };

  return (
    <div data-genui="" className="@container flex min-w-0 flex-col gap-6">
      {render(spec.root)}
      <ThreadPeek
        thread={peek ? findThread(peek.threadId) : null}
        focusReply={peek?.reply ?? false}
        signals={openSignals}
        run={run}
        onSend={send}
        onClose={() => setPeek(null)}
      />
    </div>
  );
}
