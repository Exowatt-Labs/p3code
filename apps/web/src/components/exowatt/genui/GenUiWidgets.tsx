/**
 * Exowatt: the richer generated-UI widgets (KPIs, progress, charts, kanban,
 * map, gallery, form, callout, person, code, sandboxed HTML, tabs,
 * accordion). Each is a plain renderer for one catalog type; colors come
 * from the `--gu-*` and `data-tone` tokens in index.css so they follow the
 * active theme.
 */
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { GenUiAction, GenUiElement, GenUiLane, GenUiRowItem } from "@t3tools/contracts";
import {
  ArrowDownRightIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  CopyIcon,
  ExternalLinkIcon,
  MapPinIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";

import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { Dialog, DialogPopup } from "../../ui/dialog";
import { Input } from "../../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Switch } from "../../ui/switch";
import { Textarea } from "../../ui/textarea";
import { toastManager } from "../../ui/toast";
import { clip, splitLeadingEmoji, tidyEmoji } from "./genUiText";
import { LatestReplySnippet } from "./GenUiThreadRow";

type Props<T extends GenUiElement["type"]> = Extract<GenUiElement, { type: T }>["props"];
export type GenUiRun = (action: GenUiAction) => void;

/** Quiet sentence-case label used for widget titles. */
export function WidgetLabel({ children }: { readonly children: ReactNode }) {
  return <div className="truncate text-xs leading-4 text-muted-foreground">{children}</div>;
}

/**
 * A section's heading: its status as one small dot, the title, a muted
 * count, and a hairline under it. No band, no box: spacing groups the rows.
 */
export function SectionHeader({
  tone,
  title,
  count,
}: {
  readonly tone: string;
  readonly title: ReactNode;
  readonly count?: number | undefined;
}) {
  return (
    <header data-tone={tone} className="gu-line flex h-8 shrink-0 items-center gap-2 border-b">
      {tone !== "neutral" ? (
        <span aria-hidden className="gu-tone-bg size-2 shrink-0 rounded-full" />
      ) : null}
      <h4 className="min-w-0 truncate text-sm leading-5 font-semibold text-foreground">{title}</h4>
      {count !== undefined && count > 0 ? (
        <span className="text-sm leading-5 text-muted-foreground tabular-nums">{count}</span>
      ) : null}
    </header>
  );
}

export function ActionButtons({
  actions,
  run,
  size = "xs",
}: {
  readonly actions: ReadonlyArray<GenUiAction>;
  readonly run: GenUiRun;
  readonly size?: "xs" | "sm";
}) {
  return (
    <div className="flex shrink-0 flex-wrap gap-1.5">
      {actions.map((action) => (
        <Button
          key={`${action.action}:${action.label}`}
          size={size}
          variant={action.primary ? "default" : "outline"}
          onClick={() => run(action)}
        >
          {action.label}
        </Button>
      ))}
    </div>
  );
}

function Sparkline({ values }: { readonly values: ReadonlyArray<number> }) {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const span = Math.max(...values) - min || 1;
  const points = values
    .map((v, i) => `${(i / (values.length - 1)) * 100},${28 - ((v - min) / span) * 26}`)
    .join(" ");
  return (
    <svg aria-hidden viewBox="0 0 100 30" preserveAspectRatio="none" className="h-5 w-full">
      <polyline
        points={`0,30 ${points} 100,30`}
        className="gu-tone-fill"
        style={{ opacity: 0.14 }}
        stroke="none"
      />
      <polyline
        points={points}
        fill="none"
        strokeWidth={1.5}
        vectorEffect="non-scaling-stroke"
        className="gu-tone-stroke"
      />
    </svg>
  );
}

const TREND_ICON = { up: ArrowUpRightIcon, down: ArrowDownRightIcon, flat: ArrowRightIcon };

export function MetricTile({
  label,
  value,
  hint,
  delta,
  trend,
  lane,
  spark,
}: {
  readonly label: string;
  readonly value: string;
  readonly hint?: string | undefined;
  readonly delta?: string | undefined;
  readonly trend?: "up" | "down" | "flat" | undefined;
  readonly lane?: GenUiLane | undefined;
  readonly spark?: ReadonlyArray<number> | undefined;
}) {
  const Trend = trend ? TREND_ICON[trend] : null;
  // A zero count is good news, so it drops its alarm color.
  const tone = value === "0" ? "neutral" : (lane ?? "neutral");
  const deltaTone = lane ?? (trend === "up" ? "green" : trend === "down" ? "red" : "neutral");
  return (
    // A plain stat: the number, then its label. No box; the strip lays them out.
    <div data-tone={tone} className="flex min-w-0 flex-col">
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="truncate text-2xl leading-8 font-semibold tracking-tight tabular-nums">
          {value}
        </span>
        {delta ? (
          <span
            data-tone={deltaTone}
            className="gu-tone-text inline-flex shrink-0 items-center gap-0.5 text-xs font-medium tabular-nums"
          >
            {Trend ? <Trend className="size-3.5" /> : null}
            {delta}
          </span>
        ) : null}
      </div>
      {/* The dot is the only place a metric's lane shows when it has no delta or sparkline. */}
      <div className="flex min-w-0 items-center gap-1.5">
        {tone !== "neutral" ? (
          <span aria-hidden className="gu-tone-bg size-1.5 shrink-0 rounded-full" />
        ) : null}
        <WidgetLabel>{tidyEmoji(label, false)}</WidgetLabel>
      </div>
      {spark && spark.length > 1 ? (
        <div data-tone={tone !== "neutral" ? tone : "info"}>
          <Sparkline values={spark} />
        </div>
      ) : hint ? (
        <span className="block truncate text-xs leading-5 text-muted-foreground">{hint}</span>
      ) : null}
    </div>
  );
}

const pct = (value: number, max: number | undefined) =>
  Math.max(0, Math.min(1, value / (max && max > 0 ? max : 100)));

export function ProgressView({ props }: { readonly props: Props<"Progress"> }) {
  const share = pct(props.value, props.max);
  return (
    <div data-tone={props.lane ?? "info"} className="flex min-w-0 flex-col gap-1.5 py-0.5">
      <div className="flex min-w-0 items-baseline gap-2 text-sm">
        <span className="min-w-0 flex-1 truncate font-medium">{tidyEmoji(props.label)}</span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {props.max ? `${props.value} / ${props.max}` : `${Math.round(share * 100)}%`}
        </span>
      </div>
      <div className="gu-raised h-1.5 overflow-hidden rounded-full">
        <div
          className="gu-tone-bg h-full rounded-full transition-[width] duration-500"
          style={{ width: `${share * 100}%` }}
        />
      </div>
      {props.hint ? (
        <span className="truncate text-xs text-muted-foreground">{props.hint}</span>
      ) : null}
    </div>
  );
}

export function GaugeView({ props }: { readonly props: Props<"Gauge"> }) {
  const share = pct(props.value, props.max);
  // A 240° arc; pathLength 100 makes the dash math a percentage.
  const arc = "M 14 62 A 40 40 0 1 1 86 62";
  return (
    <div
      data-tone={props.lane ?? "info"}
      className="gu-card flex h-full min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl px-3 py-3"
    >
      <div className="relative w-full max-w-36">
        <svg aria-hidden viewBox="0 0 100 74" className="w-full">
          <path
            d={arc}
            pathLength={100}
            fill="none"
            strokeWidth={8}
            strokeLinecap="round"
            stroke="var(--gu-raised)"
          />
          <path
            d={arc}
            pathLength={100}
            fill="none"
            strokeWidth={8}
            strokeLinecap="round"
            className="gu-tone-stroke"
            strokeDasharray={`${share * 100} 100`}
          />
        </svg>
        <div className="absolute inset-x-0 top-[38%] text-center text-xl leading-6 font-semibold tabular-nums">
          {props.value}
          {props.unit ? (
            <span className="text-xs font-medium text-muted-foreground">{props.unit}</span>
          ) : null}
        </div>
      </div>
      <WidgetLabel>{tidyEmoji(props.label, false)}</WidgetLabel>
      {props.hint ? (
        <span className="truncate text-xs text-muted-foreground">{props.hint}</span>
      ) : null}
    </div>
  );
}

const SERIES_TONES: ReadonlyArray<GenUiLane> = ["info", "green", "yellow", "red"];
const seriesTone = (lane: GenUiLane | undefined, index: number) =>
  lane ?? SERIES_TONES[index % SERIES_TONES.length]!;

const compact = (value: number) =>
  Math.abs(value) >= 1000
    ? new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(
        value,
      )
    : String(Math.round(value * 10) / 10);

function Legend({ series }: { readonly series: Props<"Chart">["series"] }) {
  if (series.length < 2) return null;
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1">
      {series.map((s, i) => (
        <span key={s.name} className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span data-tone={seriesTone(s.lane, i)} className="gu-tone-bg size-2 rounded-xs" />
          {s.name}
        </span>
      ))}
    </div>
  );
}

const CHART_H = 120;

export function ChartView({ props }: { readonly props: Props<"Chart"> }) {
  return (
    <div className="gu-card h-full min-w-0 rounded-xl px-4 pt-3 pb-2.5">
      <ChartBody props={props} />
    </div>
  );
}

function ChartBody({ props }: { readonly props: Props<"Chart"> }) {
  const { labels, series } = props;
  const header =
    props.title || series.length > 1 ? (
      <div className="flex min-w-0 items-center gap-3">
        {props.title ? (
          <div className="min-w-0 flex-1">
            <WidgetLabel>{tidyEmoji(props.title, false)}</WidgetLabel>
          </div>
        ) : null}
        <Legend series={series} />
      </div>
    ) : null;

  if (props.kind === "donut") {
    const values = series[0]?.values ?? [];
    const total = values.reduce((sum, v) => sum + Math.max(0, v), 0) || 1;
    const shares = values.map((v) => (Math.max(0, v) / total) * 100);
    const starts = shares.map((_, i) => shares.slice(0, i).reduce((sum, v) => sum + v, 0));
    return (
      <div className="flex min-w-0 flex-col gap-2">
        {props.title ? <WidgetLabel>{tidyEmoji(props.title, false)}</WidgetLabel> : null}
        <div className="flex min-w-0 items-center gap-4">
          <div className="relative size-28 shrink-0">
            <svg aria-hidden viewBox="0 0 42 42" className="size-full -rotate-90">
              <circle
                cx="21"
                cy="21"
                r="15.9"
                fill="none"
                stroke="var(--gu-raised)"
                strokeWidth="6"
              />
              {shares.map((share, i) => (
                <circle
                  // Slices have no identity beyond their position.
                  // oxlint-disable-next-line react/no-array-index-key
                  key={i}
                  data-tone={SERIES_TONES[i % SERIES_TONES.length]}
                  className="gu-tone-stroke"
                  cx="21"
                  cy="21"
                  r="15.9"
                  fill="none"
                  strokeWidth="6"
                  pathLength={100}
                  strokeDasharray={`${Math.max(0, share - 0.6)} ${100 - Math.max(0, share - 0.6)}`}
                  strokeDashoffset={-starts[i]!}
                />
              ))}
            </svg>
            <div className="absolute inset-0 grid place-items-center text-center">
              <span className="text-lg leading-5 font-semibold tabular-nums">
                {compact(total)}
                {props.unit ? (
                  <span className="block text-2xs text-muted-foreground">{props.unit}</span>
                ) : null}
              </span>
            </div>
          </div>
          <ul className="flex min-w-0 max-w-60 flex-1 flex-col gap-1">
            {labels.map((label, i) => (
              <li key={label} className="flex min-w-0 items-center gap-2 text-xs">
                <span
                  data-tone={SERIES_TONES[i % SERIES_TONES.length]}
                  className="gu-tone-bg size-2 shrink-0 rounded-xs"
                />
                <span className="min-w-0 flex-1 truncate">{label}</span>
                <span className="text-muted-foreground tabular-nums">
                  {Math.round(((values[i] ?? 0) / total) * 100)}%
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    );
  }

  const max = Math.max(0, ...series.flatMap((s) => s.values)) || 1;
  const grid = (
    <div aria-hidden className="pointer-events-none absolute inset-0 flex flex-col justify-between">
      {[0, 1, 2].map((i) => (
        <div key={i} className="gu-line border-t border-dashed" />
      ))}
      <div className="gu-line border-t" />
    </div>
  );
  const axis = (
    <div className="flex min-w-0 justify-between gap-1 pt-1 text-2xs text-muted-foreground tabular-nums">
      {labels.map((label, i) =>
        // Long axes show every other label.
        labels.length > 12 && i % 2 === 1 ? (
          <span key={label} className="flex-1" />
        ) : (
          <span key={label} className="min-w-0 flex-1 truncate text-center">
            {label}
          </span>
        ),
      )}
    </div>
  );

  if (props.kind === "bar") {
    return (
      <div className="flex min-w-0 flex-col gap-2">
        {header}
        <div className="flex min-w-0 gap-2">
          <div
            className="flex flex-col justify-between text-right text-2xs text-muted-foreground tabular-nums"
            style={{ height: CHART_H }}
          >
            <span>{compact(max)}</span>
            <span>0</span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="relative flex items-end gap-2 px-1" style={{ height: CHART_H }}>
              {grid}
              {labels.map((label, i) => (
                <div key={label} className="relative flex h-full min-w-0 flex-1 items-end gap-0.5">
                  {series.map((s, si) => (
                    <div
                      key={s.name}
                      data-tone={seriesTone(s.lane, si)}
                      className="gu-tone-bg min-w-0 flex-1 rounded-t-xs opacity-90 transition-opacity hover:opacity-100"
                      style={{ height: `${(Math.max(0, s.values[i] ?? 0) / max) * 100}%` }}
                    />
                  ))}
                </div>
              ))}
            </div>
            {axis}
          </div>
        </div>
      </div>
    );
  }

  // line / area
  const step = labels.length > 1 ? 100 / (labels.length - 1) : 100;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {header}
      <div className="flex min-w-0 gap-2">
        <div
          className="flex flex-col justify-between text-right text-2xs text-muted-foreground tabular-nums"
          style={{ height: CHART_H }}
        >
          <span>{compact(max)}</span>
          <span>0</span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="relative" style={{ height: CHART_H }}>
            {grid}
            <svg
              aria-hidden
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              className="absolute inset-0 size-full overflow-visible"
            >
              {series.map((s, si) => {
                const points = s.values
                  .slice(0, labels.length)
                  .map((v, i) => `${i * step},${100 - (Math.max(0, v) / max) * 96}`)
                  .join(" ");
                return (
                  <g key={s.name} data-tone={seriesTone(s.lane, si)}>
                    {props.kind === "area" ? (
                      <polygon
                        points={`0,100 ${points} ${(s.values.length - 1) * step},100`}
                        className="gu-tone-fill"
                        style={{ opacity: 0.16 }}
                      />
                    ) : null}
                    <polyline
                      points={points}
                      fill="none"
                      strokeWidth={2}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                      className="gu-tone-stroke"
                    />
                  </g>
                );
              })}
            </svg>
          </div>
          {/* Points sit on the edges, labels in centered cells: widen the axis by half a step each side. */}
          <div style={{ marginInline: `calc(-50% / ${Math.max(1, labels.length - 1)})` }}>
            {axis}
          </div>
        </div>
      </div>
    </div>
  );
}

export function KanbanView({
  lanes,
  onOpen,
  run,
  findThread,
}: {
  readonly lanes: ReadonlyArray<{
    readonly title: string;
    readonly lane?: GenUiLane | undefined;
    readonly items: ReadonlyArray<GenUiRowItem>;
  }>;
  readonly onOpen: (threadId: string) => void;
  readonly run: GenUiRun;
  /** For a card's snippet when the spec and its signals have none (the thread's last reply). */
  readonly findThread: (threadId: string | undefined) => EnvironmentThreadShell | null;
}) {
  return (
    <div
      className="grid min-w-0 gap-2.5 overflow-x-auto"
      style={{ gridTemplateColumns: `repeat(${lanes.length}, minmax(13rem, 1fr))` }}
    >
      {lanes.map((lane) => (
        <section key={lane.title} className="flex min-w-0 flex-col">
          <SectionHeader
            tone={lane.lane ?? "neutral"}
            title={tidyEmoji(lane.title, false)}
            count={lane.items.length}
          />
          <ul className="flex min-w-0 flex-col gap-1.5 pt-2">
            {lane.items.length === 0 ? (
              <li className="px-2 py-3 text-center text-xs text-muted-foreground">Empty</li>
            ) : null}
            {lane.items.map((item) => {
              const { emoji, rest } = splitLeadingEmoji(item.title);
              const main = item.actions?.find((a) => a.primary) ?? null;
              return (
                <li
                  key={`${item.threadId ?? ""}:${item.title}`}
                  data-tone={item.lane ?? "neutral"}
                  className={cn(
                    "gu-raised flex min-w-0 flex-col gap-1 rounded-lg px-2.5 py-2",
                    item.threadId && "cursor-pointer gu-hover",
                  )}
                  onClick={item.threadId ? () => onOpen(item.threadId!) : undefined}
                >
                  <div className="flex min-w-0 items-start gap-1.5">
                    {emoji ? <span className="text-sm leading-none">{emoji}</span> : null}
                    <span className="line-clamp-2 min-w-0 flex-1 text-sm leading-5 font-medium">
                      {rest}
                    </span>
                    {item.lane && item.lane !== "neutral" ? (
                      <span
                        aria-hidden
                        className="gu-tone-bg mt-2 size-1.5 shrink-0 rounded-full"
                      />
                    ) : null}
                  </div>
                  {item.snippet || item.detail ? (
                    <p className="line-clamp-2 text-xs leading-4 text-muted-foreground">
                      {clip(tidyEmoji(item.snippet ?? item.detail ?? "", false), 160)}
                    </p>
                  ) : findThread(item.threadId) ? (
                    <LatestReplySnippet thread={findThread(item.threadId)!} />
                  ) : null}
                  {main ? (
                    <div
                      className="pt-0.5"
                      onClick={(event) => event.stopPropagation()}
                      onKeyDown={(event) => event.stopPropagation()}
                      role="presentation"
                    >
                      <Button size="xs" onClick={() => run(main)}>
                        {main.label}
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

const TILE = 256;

/** A map pin card from OpenStreetMap tiles (no key); dark themes get them inverted. */
export function MapView({ props, run }: { readonly props: Props<"Map">; readonly run: GenUiRun }) {
  const zoom = props.zoom ?? 14;
  const n = 2 ** zoom;
  const fx = ((props.lng + 180) / 360) * n;
  const latRad = (props.lat * Math.PI) / 180;
  const fy = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  const tx = Math.floor(fx);
  const ty = Math.floor(fy);
  const tiles: Array<{ x: number; y: number; key: string }> = [];
  for (let dy = -1; dy <= 1; dy++)
    for (let dx = -2; dx <= 2; dx++) tiles.push({ x: tx + dx, y: ty + dy, key: `${dx}:${dy}` });
  const href =
    props.url ??
    `https://www.openstreetmap.org/?mlat=${props.lat}&mlon=${props.lng}#map=${zoom}/${props.lat}/${props.lng}`;
  return (
    <button
      type="button"
      onClick={() => run({ label: "Open", action: "open_url", url: href })}
      className="gu-card group flex min-w-0 flex-col overflow-hidden rounded-xl text-left"
    >
      <div className="relative h-36 w-full overflow-hidden bg-gu-raised">
        <div
          className="absolute"
          style={{
            left: `calc(50% - ${(fx - tx + 2) * TILE}px)`,
            top: `calc(50% - ${(fy - ty + 1) * TILE}px)`,
            width: TILE * 5,
            height: TILE * 3,
          }}
        >
          {tiles.map((tile) => (
            <img
              key={tile.key}
              alt=""
              loading="lazy"
              src={`https://tile.openstreetmap.org/${zoom}/${((tile.x % n) + n) % n}/${tile.y}.png`}
              className="gu-map-tile absolute size-64 max-w-none"
              style={{ left: (tile.x - tx + 2) * TILE, top: (tile.y - ty + 1) * TILE }}
            />
          ))}
        </div>
        <MapPinIcon className="absolute top-1/2 left-1/2 size-7 -translate-x-1/2 -translate-y-full fill-error text-white drop-shadow" />
        <span className="absolute right-1.5 bottom-1 text-3xs text-muted-foreground">
          © OpenStreetMap
        </span>
      </div>
      <div className="flex min-w-0 items-center gap-2 px-3 py-2">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{tidyEmoji(props.title)}</span>
          {props.subtitle ? (
            <span className="block truncate text-xs text-muted-foreground">{props.subtitle}</span>
          ) : null}
        </span>
        <ExternalLinkIcon className="size-3.5 shrink-0 text-muted-foreground group-hover:text-foreground" />
      </div>
    </button>
  );
}

export function GalleryView({
  images,
  layout = "grid",
  run,
}: {
  readonly images: Props<"Gallery">["images"];
  readonly layout?: "grid" | "strip" | undefined;
  readonly run: GenUiRun;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const shown = open === null ? null : images[open];
  return (
    <>
      <div
        className={cn(
          "min-w-0 gap-2",
          layout === "strip"
            ? "flex snap-x overflow-x-auto pb-1 [&>*]:w-44 [&>*]:shrink-0 [&>*]:snap-start"
            : "grid grid-cols-2 @lg:grid-cols-3 @3xl:grid-cols-4",
        )}
      >
        {images.map((image, i) => (
          <button
            key={image.url}
            type="button"
            onClick={() => setOpen(i)}
            className="group flex min-w-0 flex-col gap-1 text-left"
          >
            <span className="gu-card block overflow-hidden rounded-lg">
              <img
                src={image.url}
                alt={image.caption ?? ""}
                loading="lazy"
                referrerPolicy="no-referrer"
                className="aspect-[4/3] w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
              />
            </span>
            {image.caption ? (
              <span className="truncate px-0.5 text-xs text-muted-foreground">{image.caption}</span>
            ) : null}
          </button>
        ))}
      </div>
      <Dialog
        open={shown !== null && shown !== undefined}
        onOpenChange={(next) => (next ? undefined : setOpen(null))}
      >
        <DialogPopup className="max-w-4xl overflow-hidden">
          {shown ? (
            <div className="flex flex-col">
              <img
                src={shown.url}
                alt={shown.caption ?? ""}
                referrerPolicy="no-referrer"
                className="max-h-[75vh] w-full bg-black object-contain"
              />
              <div className="flex items-center gap-2 px-4 py-2.5">
                <span className="min-w-0 flex-1 truncate text-sm">{shown.caption}</span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {(open ?? 0) + 1} / {images.length}
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={(open ?? 0) === 0}
                  onClick={() => setOpen((open ?? 0) - 1)}
                >
                  Prev
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={(open ?? 0) >= images.length - 1}
                  onClick={() => setOpen((open ?? 0) + 1)}
                >
                  Next
                </Button>
                {shown.href ? (
                  <Button
                    size="xs"
                    onClick={() => run({ label: "Open", action: "open_url", url: shown.href })}
                  >
                    <ExternalLinkIcon />
                    Open
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </DialogPopup>
      </Dialog>
    </>
  );
}

type FormValue = string | number | boolean;

/** The message a filled form sends: its template, else "label: answer" lines. */
export function formMessage(props: Props<"Form">, values: Record<string, FormValue>): string {
  const answer = (name: string) => {
    const value = values[name];
    return typeof value === "boolean" ? (value ? "yes" : "no") : String(value ?? "");
  };
  if (props.template)
    return props.template.replace(/\{(\w+)\}/g, (_, name: string) => answer(name));
  const lines = props.fields.map((field) => `${field.label}: ${answer(field.name)}`);
  return [props.title ? `${props.title}:` : null, ...lines].filter(Boolean).join("\n");
}

export function FormView({
  props,
  onSubmit,
}: {
  readonly props: Props<"Form">;
  /** Sends the message; resolves true once it is queued. */
  readonly onSubmit: (text: string) => Promise<boolean>;
}) {
  const id = useId();
  const initial = () =>
    Object.fromEntries(
      props.fields.map((field) => [
        field.name,
        field.default ??
          (field.kind === "toggle"
            ? false
            : field.kind === "select"
              ? (field.options?.[0] ?? "")
              : ""),
      ]),
    ) as Record<string, FormValue>;
  const [values, setValues] = useState<Record<string, FormValue>>(initial);
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const set = (name: string, value: FormValue) =>
    setValues((current) => ({ ...current, [name]: value }));
  const missing = props.fields.some(
    (field) => field.required && String(values[field.name] ?? "").trim() === "",
  );
  return (
    <form
      className="flex min-w-0 flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (missing || state === "sending") return;
        setState("sending");
        void onSubmit(formMessage(props, values)).then((sent) => setState(sent ? "sent" : "idle"));
      }}
    >
      {props.title ? <WidgetLabel>{tidyEmoji(props.title, false)}</WidgetLabel> : null}
      {props.intro ? <p className="-mt-1.5 text-xs text-muted-foreground">{props.intro}</p> : null}
      <div className="grid min-w-0 grid-cols-1 gap-x-3 gap-y-2.5 @md:grid-cols-2">
        {props.fields.map((field) => {
          const fieldId = `${id}-${field.name}`;
          const wide = field.kind === "textarea";
          const label = (
            <label htmlFor={fieldId} className="text-xs font-medium text-muted-foreground">
              {field.label}
              {field.required ? <span className="text-error"> *</span> : null}
            </label>
          );
          if (field.kind === "toggle") {
            return (
              <div
                key={field.name}
                className="flex min-w-0 items-center justify-between gap-3 @md:col-span-2"
              >
                {label}
                <Switch
                  id={fieldId}
                  checked={values[field.name] === true}
                  onCheckedChange={(checked) => set(field.name, checked)}
                />
              </div>
            );
          }
          return (
            <div
              key={field.name}
              className={cn("flex min-w-0 flex-col gap-1", wide && "@md:col-span-2")}
            >
              {label}
              {field.kind === "select" ? (
                <Select
                  value={String(values[field.name] ?? "")}
                  onValueChange={(value) => set(field.name, String(value ?? ""))}
                >
                  <SelectTrigger id={fieldId} size="sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    {(field.options ?? []).map((option) => (
                      <SelectItem key={option} value={option}>
                        {option}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              ) : field.kind === "textarea" ? (
                <Textarea
                  id={fieldId}
                  placeholder={field.placeholder}
                  value={String(values[field.name] ?? "")}
                  onChange={(event) => set(field.name, event.currentTarget.value)}
                />
              ) : (
                <Input
                  id={fieldId}
                  size="sm"
                  type={field.kind}
                  placeholder={field.placeholder}
                  value={String(values[field.name] ?? "")}
                  onChange={(event) => set(field.name, event.currentTarget.value)}
                />
              )}
            </div>
          );
        })}
      </div>
      <div className="flex items-center justify-end gap-2">
        {state === "sent" ? <span className="text-xs text-muted-foreground">Sent</span> : null}
        <Button size="sm" type="submit" disabled={missing || state === "sending"}>
          {props.submitLabel ?? "Send"}
        </Button>
      </div>
    </form>
  );
}

export function CalloutView({
  props,
  run,
}: {
  readonly props: Props<"Callout">;
  readonly run: GenUiRun;
}) {
  const { emoji, rest } = splitLeadingEmoji(props.title);
  return (
    <div
      data-tone={props.lane ?? "info"}
      className="gu-band relative flex min-w-0 items-start gap-3 overflow-hidden rounded-xl py-2.5 pr-3 pl-4"
    >
      <span aria-hidden className="gu-tone-bg absolute inset-y-0 left-0 w-[3px]" />
      {emoji ? <span className="pt-px text-base leading-5">{emoji}</span> : null}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="gu-tone-text text-sm font-semibold">{rest}</div>
        {props.body ? (
          <p className="text-sm leading-5 whitespace-pre-wrap text-foreground/85">{props.body}</p>
        ) : null}
      </div>
      {props.actions?.length ? (
        <ActionButtons
          actions={
            props.actions.some((action) => action.primary)
              ? props.actions
              : props.actions.map((action, i) => (i === 0 ? { ...action, primary: true } : action))
          }
          run={run}
        />
      ) : null}
    </div>
  );
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]!.toUpperCase())
    .join("");

export function PersonView({
  props,
  run,
}: {
  readonly props: Props<"Person">;
  readonly run: GenUiRun;
}) {
  const [broken, setBroken] = useState(false);
  return (
    <div
      data-tone={props.lane ?? "neutral"}
      className="gu-card flex min-w-0 items-start gap-3 rounded-xl p-3"
    >
      <span className="relative shrink-0">
        {props.avatarUrl && !broken ? (
          <img
            src={props.avatarUrl}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => setBroken(true)}
            className="size-10 rounded-full object-cover"
          />
        ) : (
          <span className="gu-tone-soft gu-tone-text grid size-10 place-items-center rounded-full text-sm font-semibold">
            {initials(props.name)}
          </span>
        )}
        {props.lane && props.lane !== "neutral" ? (
          <span className="gu-tone-bg absolute -right-0.5 -bottom-0.5 size-3 rounded-full ring-2 ring-gu-card" />
        ) : null}
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-sm font-semibold">{props.name}</span>
          {props.status ? (
            <span className="truncate text-xs text-muted-foreground">{props.status}</span>
          ) : null}
        </div>
        {props.role ? (
          <span className="truncate text-xs text-muted-foreground">{props.role}</span>
        ) : null}
        {props.detail ? (
          <p className="mt-1 line-clamp-3 text-sm leading-5">{props.detail}</p>
        ) : null}
        {props.actions?.length ? (
          <div className="mt-2">
            <ActionButtons actions={props.actions} run={run} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function CodeView({ props }: { readonly props: Props<"Code"> }) {
  const lines = props.code.replace(/\n$/, "").split("\n");
  const diff = props.diff ?? props.language === "diff";
  return (
    <div className="gu-card min-w-0 overflow-hidden rounded-xl">
      <div className="flex h-8 items-center gap-2 border-b gu-line px-3">
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
          {props.title ?? props.language ?? "code"}
        </span>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label="Copy code"
          onClick={() =>
            void navigator.clipboard
              .writeText(props.code)
              .then(() => toastManager.add({ type: "success", title: "Copied" }))
          }
        >
          <CopyIcon />
        </Button>
      </div>
      <pre className="max-h-80 overflow-auto py-2 font-mono text-xs leading-5">
        {lines.map((line, i) => {
          const tone = diff
            ? line.startsWith("+") && !line.startsWith("+++")
              ? "green"
              : line.startsWith("-") && !line.startsWith("---")
                ? "red"
                : line.startsWith("@@")
                  ? "info"
                  : null
            : null;
          return (
            <div
              // Lines have no identity beyond their position.
              // oxlint-disable-next-line react/no-array-index-key
              key={i}
              data-tone={tone ?? undefined}
              className={cn(
                "px-3 whitespace-pre",
                tone && "gu-tone-soft",
                tone === "info" && "gu-tone-text",
              )}
            >
              {line || " "}
            </div>
          );
        })}
      </pre>
    </div>
  );
}

const THEME_VARS: ReadonlyArray<[string, string]> = [
  ["--bg", "--gu-card"],
  ["--fg", "--foreground"],
  ["--muted", "--muted-foreground"],
  ["--card", "--gu-raised"],
  ["--border", "--gu-line"],
  ["--accent", "--primary"],
  ["--green", "--success"],
  ["--yellow", "--warning"],
  ["--red", "--error"],
  ["--blue", "--info"],
];

/**
 * The sandbox document: the agent's HTML behind a CSP that allows only inline
 * code and https/data images (no fetch, no forms, no frames), plus a tiny
 * script that reports its height to the parent.
 */
export function sandboxDocument(html: string, vars: string): string {
  const csp =
    "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:";
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><style>:root{${vars}}html,body{margin:0;}body{padding:8px 12px;background:transparent;color:var(--fg);font:13px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}*{box-sizing:border-box}</style></head><body>${html}<script>(()=>{const post=()=>parent.postMessage({p3uiHeight:Math.ceil(document.body.getBoundingClientRect().height)+2},"*");new ResizeObserver(post).observe(document.body);addEventListener("load",post);post()})()</script></body></html>`;
}

export function HtmlView({ props }: { readonly props: Props<"Html"> }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(props.height ?? 160);
  const [vars, setVars] = useState<string | null>(null);
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const style = getComputedStyle(host);
    setVars(
      THEME_VARS.map(([name, from]) => `${name}:${style.getPropertyValue(from).trim()};`).join(""),
    );
  }, []);
  useEffect(() => {
    if (props.height) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return;
      const next = Number((event.data as { p3uiHeight?: unknown } | null)?.p3uiHeight);
      if (Number.isFinite(next)) setHeight(Math.max(40, Math.min(1200, Math.ceil(next))));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [props.height]);
  return (
    <div ref={hostRef} className="gu-card min-w-0 overflow-hidden rounded-xl">
      {props.title ? (
        <div className="px-3 pt-2.5">
          <WidgetLabel>{props.title}</WidgetLabel>
        </div>
      ) : null}
      {/* Mounted once the theme is read, so the frame loads its document exactly once. */}
      {vars === null ? (
        <div style={{ height }} />
      ) : (
        <iframe
          ref={frameRef}
          title={props.title ?? "Generated view"}
          // No allow-same-origin: the frame gets an opaque origin, so it cannot
          // reach the app, its storage or its cookies.
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={sandboxDocument(props.html, vars)}
          // Same (light) scheme as its document, so the frame stays transparent.
          className="block w-full border-0 [color-scheme:light]"
          style={{ height }}
        />
      )}
    </div>
  );
}

export function TabsView({
  tabs,
  panels,
}: {
  readonly tabs: ReadonlyArray<string>;
  readonly panels: ReadonlyArray<ReactNode>;
}) {
  const [active, setActive] = useState(0);
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <div
        role="tablist"
        className="gu-raised flex w-fit max-w-full gap-0.5 overflow-x-auto rounded-lg p-0.5"
      >
        {tabs.map((tab, i) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={i === active}
            onClick={() => setActive(i)}
            className={cn(
              "h-7 shrink-0 rounded-md px-3 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground",
              i === active && "gu-card text-foreground",
            )}
          >
            {tidyEmoji(tab)}
          </button>
        ))}
      </div>
      <div role="tabpanel" className="min-w-0">
        {panels[active] ?? null}
      </div>
    </div>
  );
}

export function AccordionView({
  items,
  panels,
}: {
  readonly items: Props<"Accordion">["items"];
  readonly panels: ReadonlyArray<ReactNode>;
}) {
  const [open, setOpen] = useState<ReadonlySet<number>>(
    () => new Set(items.flatMap((item, i) => (item.open ? [i] : []))),
  );
  return (
    <div className="gu-card flex min-w-0 flex-col overflow-hidden rounded-xl">
      {items.map((item, i) => {
        const isOpen = open.has(i);
        return (
          <div key={item.title} className={cn(i > 0 && "border-t gu-line")}>
            <button
              type="button"
              aria-expanded={isOpen}
              onClick={() =>
                setOpen((current) => {
                  const next = new Set(current);
                  if (next.has(i)) next.delete(i);
                  else next.add(i);
                  return next;
                })
              }
              className="gu-hover flex h-10 w-full min-w-0 items-center gap-2 px-3 text-left"
            >
              <span className="min-w-0 flex-1 truncate text-sm font-medium">
                {tidyEmoji(item.title)}
              </span>
              {item.hint ? (
                <span className="shrink-0 text-xs text-muted-foreground">{item.hint}</span>
              ) : null}
              <ChevronDownIcon
                className={cn(
                  "size-4 shrink-0 text-muted-foreground transition-transform",
                  isOpen && "rotate-180",
                )}
              />
            </button>
            {isOpen ? <div className="min-w-0 px-3 pt-0.5 pb-3">{panels[i] ?? null}</div> : null}
          </div>
        );
      })}
    </div>
  );
}
