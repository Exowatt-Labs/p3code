import { SquareArrowOutUpRightIcon } from "lucide-react";
import { memo } from "react";
import { cn } from "~/lib/utils";
import { type WorkspaceState } from "../../session-logic";
import { type TimelineRow } from "./timelineRowContext";

const END_STATE_PRESENTATION: Record<
  WorkspaceState["endState"],
  { readonly label: string; readonly className: string }
> = {
  complete: { label: "Complete", className: "text-success-foreground" },
  "awaiting-human": { label: "Awaiting you", className: "text-warning-foreground" },
  "mid-work": { label: "Mid-work", className: "text-info-foreground" },
  "blocked-approval": { label: "Blocked on approval", className: "text-warning-foreground" },
};

/** How the turn ended, as a dot and a label in its status colour. */
export function WorkspaceEndStateLabel({
  endState,
  className,
}: {
  endState: WorkspaceState["endState"];
  className?: string;
}) {
  const presentation = END_STATE_PRESENTATION[endState];
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 font-medium",
        presentation.className,
        className,
      )}
    >
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {presentation.label}
    </span>
  );
}

export const WorkspaceStateTimelineRow = memo(function WorkspaceStateTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "workspace-state" }>;
}) {
  const { workspaceState } = row;
  return (
    <section className="mx-auto my-3 w-full max-w-3xl rounded-2xl border border-border/80 bg-card/70 p-4 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="font-medium text-foreground">Session state</h3>
        <WorkspaceEndStateLabel className="text-xs" endState={workspaceState.endState} />
      </div>
      {workspaceState.question ? (
        <p className="mt-2 text-foreground">{workspaceState.question}</p>
      ) : null}
      {workspaceState.openItems.length > 0 ? (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
          {workspaceState.openItems.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      ) : null}
      {workspaceState.feadsEpic ? (
        <a
          className="mt-2.5 inline-flex items-center gap-1.5 text-xs text-secondary-label hover:text-foreground"
          href={`https://feads.apps.exowatt.com/#/issues?issue=${encodeURIComponent(workspaceState.feadsEpic)}`}
          target="_blank"
          rel="noreferrer"
        >
          <SquareArrowOutUpRightIcon aria-hidden className="size-3" />
          <span className="font-mono">{workspaceState.feadsEpic}</span>
        </a>
      ) : null}
    </section>
  );
});
