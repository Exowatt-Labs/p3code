import type {
  ExowattThreadOriginSummary,
  ExowattThreadRelationshipThread,
} from "@t3tools/client-runtime/state/exowatt-thread-relationships";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { cn } from "~/lib/utils";

export interface ExowattSidebarRelationshipThread extends ExowattThreadRelationshipThread {
  readonly environmentId: string;
}

function RelationshipLink(props: {
  readonly thread: ExowattSidebarRelationshipThread;
  readonly projectLabel: string | null;
  readonly currentProjectId: string;
  readonly onNavigate: (thread: ExowattSidebarRelationshipThread) => void;
}) {
  const isDifferentProject = props.thread.projectId !== props.currentProjectId;
  return (
    <a
      href={`/${props.thread.environmentId}/${props.thread.id}`}
      className="block min-w-0 truncate rounded-sm px-1.5 py-1 text-left text-xs hover:bg-sidebar-row-hover hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onClick={(event) => {
        event.stopPropagation();
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        props.onNavigate(props.thread);
      }}
    >
      {isDifferentProject && props.projectLabel ? (
        <span className="text-muted-foreground">{props.projectLabel} · </span>
      ) : null}
      <span>{props.thread.title}</span>
    </a>
  );
}

function RelationshipPopup(props: {
  readonly origin: ExowattThreadOriginSummary | null;
  readonly originThread: ExowattSidebarRelationshipThread | null;
  readonly createdBy: ReadonlyArray<ExowattSidebarRelationshipThread>;
  readonly currentProjectId: string;
  readonly projectTitleByKey: ReadonlyMap<string, string>;
  readonly onNavigate: (thread: ExowattSidebarRelationshipThread) => void;
}) {
  const hasOrigin = props.origin !== null;
  const hasCreatedThreads = props.createdBy.length > 0;
  return (
    <PopoverPopup align="start" className="w-64 max-w-[calc(100vw-2rem)]" side="bottom">
      <div className="space-y-2">
        {hasOrigin ? (
          <div>
            <p className="px-1.5 pb-0.5 text-[11px] text-muted-foreground">Created by</p>
            {props.originThread ? (
              <RelationshipLink
                thread={props.originThread}
                projectLabel={
                  props.projectTitleByKey.get(
                    `${props.originThread.environmentId}:${props.originThread.projectId}`,
                  ) ?? null
                }
                currentProjectId={props.currentProjectId}
                onNavigate={props.onNavigate}
              />
            ) : (
              <p className="px-1.5 py-1 text-xs text-muted-foreground">
                Another thread ({props.origin?.threadId})
              </p>
            )}
          </div>
        ) : null}
        {hasCreatedThreads ? (
          <div>
            <p className="px-1.5 pb-0.5 text-[11px] text-muted-foreground">Dispatched threads</p>
            <div className="max-h-48 overflow-y-auto">
              {props.createdBy.map((thread) => (
                <RelationshipLink
                  key={`${thread.environmentId}:${thread.id}`}
                  thread={thread}
                  projectLabel={
                    props.projectTitleByKey.get(`${thread.environmentId}:${thread.projectId}`) ??
                    null
                  }
                  currentProjectId={props.currentProjectId}
                  onNavigate={props.onNavigate}
                />
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </PopoverPopup>
  );
}

export function ExowattSidebarRelationshipChip(props: {
  readonly origin: ExowattThreadOriginSummary | null;
  readonly originThread: ExowattSidebarRelationshipThread | null;
  readonly createdBy: ReadonlyArray<ExowattSidebarRelationshipThread>;
  readonly currentProjectId: string;
  readonly density: "compact" | "comfortable";
  readonly projectTitleByKey: ReadonlyMap<string, string>;
  readonly onNavigate: (thread: ExowattSidebarRelationshipThread) => void;
}) {
  if (props.origin === null && props.createdBy.length === 0) return null;

  const originLabel = props.origin?.title ?? "another thread";
  const hasPopup = props.origin !== null || props.createdBy.length > 0;
  return (
    <Popover>
      <PopoverTrigger
        nativeButton={false}
        openOnHover
        render={
          <span
            role="button"
            tabIndex={0}
            data-exowatt-relationship-chip=""
            aria-label={`Thread relationships: ${props.origin ? `via ${originLabel}` : ""}${props.createdBy.length > 0 ? `, dispatched ${props.createdBy.length}` : ""}`}
            className={cn(
              // Relationship metadata must never compete with the thread title
              // for flex space. The popover carries the full titles; inline is
              // deliberately limited to these fixed-width status glyphs.
              "inline-flex w-10 max-w-10 shrink-0 items-center justify-end gap-0.5 overflow-hidden rounded-sm text-muted-foreground/75 outline-none hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring",
              props.density === "compact" ? "text-[10px]" : "text-[11px]",
            )}
            // Match the row's other nested controls: the chip owns both clicks
            // so they never select or rename the containing row.
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
          />
        }
      >
        {props.origin ? <span aria-hidden>↖</span> : null}
        {props.createdBy.length > 0 ? (
          <span aria-hidden className="tabular-nums">
            ↳ {props.createdBy.length}
          </span>
        ) : null}
      </PopoverTrigger>
      {hasPopup ? (
        <RelationshipPopup
          origin={props.origin}
          originThread={props.originThread}
          createdBy={props.createdBy}
          currentProjectId={props.currentProjectId}
          projectTitleByKey={props.projectTitleByKey}
          onNavigate={props.onNavigate}
        />
      ) : null}
    </Popover>
  );
}
