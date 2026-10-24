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

const LANE_BADGE = {
  green: "success",
  yellow: "warning",
  red: "error",
  neutral: "secondary",
} as const satisfies Record<GenUiLane, string>;

const LANE_BLOCK: Record<GenUiLane, string> = {
  green: "border-l-success bg-success/12",
  yellow: "border-l-warning bg-warning/14",
  red: "border-l-error bg-error/12",
  neutral: "border-l-border bg-muted/60",
};

const LANE_EMOJI: Record<GenUiLane, string> = { green: "🟢", yellow: "🟡", red: "🔴", neutral: "" };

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

const HOUR_PX = 32;

/** The visible hour range: the spec's, else 8-20 widened to fit every block. */
function scheduleHours(props: Extract<GenUiElement, { type: "Schedule" }>["props"]) {
  let first = 8;
  let last = 20;
  for (const day of props.days) {
    for (const block of day.blocks) {
      first = Math.min(first, Math.floor(minutes(block.start) / 60));
      last = Math.max(last, Math.ceil(minutes(block.end) / 60));
    }
  }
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
    <div className="flex flex-col gap-2">
      {props.title ? <div className="text-sm font-medium">{props.title}</div> : null}
      <div className="flex min-w-0 overflow-x-auto rounded-md border border-border">
        <div
          className="relative w-10 shrink-0 border-r border-border pt-6"
          style={{ height: height + 24 }}
        >
          {hours.map((hour, i) => (
            <span
              key={hour}
              className="absolute right-1 text-2xs text-muted-foreground"
              style={{ top: 24 + i * HOUR_PX - 6 }}
            >
              {hour}:00
            </span>
          ))}
        </div>
        {props.days.map((day) => (
          <div key={day.label} className="min-w-36 flex-1 border-r border-border last:border-r-0">
            <div className="h-6 border-b border-border px-2 text-xs leading-6 font-medium">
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
                    className={cn(
                      "absolute inset-x-1 overflow-hidden rounded-sm border-l-2 px-1.5 py-0.5 text-left text-xs",
                      LANE_BLOCK[block.lane ?? "neutral"],
                    )}
                    style={{ top, height: blockHeight }}
                  >
                    <div className="truncate font-medium">
                      {block.lane && block.lane !== "neutral" ? `${LANE_EMOJI[block.lane]} ` : ""}
                      {block.title}
                    </div>
                    {blockHeight >= 30 ? (
                      <div className="truncate text-2xs text-muted-foreground">
                        {block.start}–{block.end}
                        {block.detail ? ` · ${block.detail}` : ""}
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
    <ul className="flex flex-col gap-1">
      {signals.map((signal) => (
        <li key={signal.id} className="flex min-w-0 items-center gap-2 text-sm">
          <span className="min-w-0 flex-1 truncate">
            {LANE_EMOJI[signal.lane as GenUiLane]} {signal.title}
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

  const render = (id: string): ReactNode => {
    const element = spec.elements[id];
    if (!element) return null;
    const children = (element.children ?? []).map((child) => (
      <Fragment key={child}>{render(child)}</Fragment>
    ));
    switch (element.type) {
      case "Stack":
        return (
          <div
            className={cn(
              "flex min-w-0 gap-3",
              element.props.direction === "row" ? "flex-row flex-wrap items-start" : "flex-col",
            )}
          >
            {children}
          </div>
        );
      case "Card":
        return (
          <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-3">
            {element.props.title ? (
              <div className="text-sm font-semibold">{element.props.title}</div>
            ) : null}
            {element.props.description ? (
              <p className="text-xs text-muted-foreground">{element.props.description}</p>
            ) : null}
            {children}
          </div>
        );
      case "Heading":
        return <h3 className="text-base font-semibold">{element.props.text}</h3>;
      case "Text":
        return (
          <p
            className={cn(
              "text-sm whitespace-pre-wrap",
              element.props.muted && "text-muted-foreground",
            )}
          >
            {element.props.content}
          </p>
        );
      case "Badge":
        return (
          <Badge variant={LANE_BADGE[element.props.lane ?? "neutral"]}>{element.props.label}</Badge>
        );
      case "Metric":
        return (
          <div className="flex min-w-24 flex-col rounded-md border border-border px-3 py-2">
            <span className="text-2xs text-muted-foreground">{element.props.label}</span>
            <span className="text-lg font-semibold">{element.props.value}</span>
            {element.props.hint ? (
              <span className="text-2xs text-muted-foreground">{element.props.hint}</span>
            ) : null}
          </div>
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
                    <TableCell key={column.key}>{String(row[column.key] ?? "")}</TableCell>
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
          <ul className="flex flex-col divide-y divide-border">
            {element.props.items.map((item) => (
              <li key={item.title} className="flex min-w-0 items-start gap-2 py-1.5">
                <div className="min-w-0 flex-1">
                  <div className="text-sm">
                    {item.lane && item.lane !== "neutral" ? `${LANE_EMOJI[item.lane]} ` : ""}
                    {item.threadId ? (
                      <button
                        type="button"
                        className="hover:underline"
                        onClick={() =>
                          run({ label: "Open", action: "open_thread", threadId: item.threadId })
                        }
                      >
                        {item.title}
                      </button>
                    ) : (
                      item.title
                    )}
                  </div>
                  {item.detail ? (
                    <div className="text-xs text-muted-foreground">{item.detail}</div>
                  ) : null}
                </div>
                {item.actions ? <ActionButtons actions={item.actions} run={run} /> : null}
              </li>
            ))}
          </ul>
        );
      case "Choice": {
        const { pick, runnerUp } = element.props;
        return (
          <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-3">
            <div className="text-xs text-muted-foreground">{element.props.question}</div>
            <div className="flex min-w-0 gap-3">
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
                  <span className="truncate">{pick.title}</span>
                  {pick.price ? (
                    <span className="text-xs font-normal text-muted-foreground">{pick.price}</span>
                  ) : null}
                </div>
                <p className="mt-1 text-sm">{pick.why}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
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
          <ol className="flex flex-col gap-1.5">
            {element.props.steps.map((step) => (
              <li key={step.title} className="flex items-start gap-2 text-sm">
                <span className="mt-0.5">{STEP_ICON[step.status]}</span>
                <span className="min-w-0 flex-1">
                  {step.title}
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
            className="flex min-w-0 items-center gap-3 rounded-lg border border-border bg-card px-3 py-2 text-left hover:bg-accent"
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

  return <div className="flex min-w-0 flex-col gap-3">{render(spec.root)}</div>;
}
