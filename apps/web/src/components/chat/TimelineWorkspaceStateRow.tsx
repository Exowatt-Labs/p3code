import { memo } from "react";
import { type WorkspaceState } from "../../session-logic";
import { type TimelineRow } from "./timelineRowContext";

function workspaceStateLabel(endState: WorkspaceState["endState"]): string {
  switch (endState) {
    case "complete":
      return "Complete";
    case "awaiting-human":
      return "Awaiting you";
    case "mid-work":
      return "Mid-work";
    case "blocked-approval":
      return "Blocked on approval";
  }
}

export const WorkspaceStateTimelineRow = memo(function WorkspaceStateTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "workspace-state" }>;
}) {
  const { workspaceState } = row;
  return (
    <section className="mx-auto my-3 w-full max-w-3xl rounded-xl border border-primary/20 bg-primary/[0.035] px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-foreground">Session state</span>
        <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
          {workspaceStateLabel(workspaceState.endState)}
        </span>
      </div>
      {workspaceState.question ? (
        <p className="mt-2 font-medium text-foreground">{workspaceState.question}</p>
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
          className="mt-2 inline-flex rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-primary hover:underline"
          href={`https://feads.apps.exowatt.com/#/issues?issue=${encodeURIComponent(workspaceState.feadsEpic)}`}
          target="_blank"
          rel="noreferrer"
        >
          {workspaceState.feadsEpic}
        </a>
      ) : null}
    </section>
  );
});
