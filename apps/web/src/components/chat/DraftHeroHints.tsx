import type { ResolvedKeybindingsConfig } from "@t3tools/contracts";
import { FolderIcon, KeyboardIcon, SettingsIcon, ShieldIcon, GitBranchIcon } from "lucide-react";
import { type ReactNode, useMemo } from "react";

import { cn } from "~/lib/utils";
import { StartTruncatedPath } from "../StartTruncatedPath";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  buildDraftHeroKeybindingHints,
  type DraftHeroKeybindingHint,
  type DraftHeroProjectSummary,
} from "./DraftHeroHints.logic";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

interface DraftHeroHintsProps {
  readonly keybindings: ResolvedKeybindingsConfig;
  /** Null while no project is selected: only the shortcuts card renders. */
  readonly project: DraftHeroProjectSummary | null;
  /**
   * Inline control that changes the project's default model; when absent the
   * card shows the model as read-only text (older servers without project
   * setting overrides).
   */
  readonly defaultModelControl?: ReactNode;
  readonly onOpenProjectSettings?: (() => void) | undefined;
  readonly onOpenKeybindings?: (() => void) | undefined;
}

const CARD_CLASS =
  "pointer-events-auto rounded-2xl border border-border/70 bg-card/75 p-5 text-sm text-muted-foreground shadow-xs backdrop-blur-md";

// Container-query breakpoint `@min-[68rem]/draft-hero` (the hero overlay is
// `@container/draft-hero`, see ChatView): above it the shortcuts card stands
// beside the composer — the composer's 48rem plus a 1.25rem gap and the 16rem
// card, with a little room. Below it the card drops under the project card.
// Keyed to the pane, not the window, so an open sidebar or right panel counts.
// Written out literally everywhere so Tailwind's scanner sees the classes.

/**
 * Orientation cards around the empty new-thread composer. Rendered as grid
 * items of the composer stack (see ChatView's hero layout): the project card
 * sits under the composer in the first column; the shortcuts card sits under
 * it on narrow panes and in a second column beside the composer on wide ones.
 * Everything is in flow, so a short window scrolls instead of clipping.
 */
export function DraftHeroHints({
  keybindings,
  project,
  defaultModelControl,
  onOpenProjectSettings,
  onOpenKeybindings,
}: DraftHeroHintsProps) {
  const hints = useMemo(() => buildDraftHeroKeybindingHints(keybindings), [keybindings]);
  const shortcuts =
    hints.length > 0 ? <ShortcutsCard hints={hints} onOpenKeybindings={onOpenKeybindings} /> : null;

  return (
    <>
      {project ? (
        <div className="col-start-1 mt-5" data-draft-hero-hints="project">
          <ProjectCard
            project={project}
            defaultModelControl={defaultModelControl}
            onOpenProjectSettings={onOpenProjectSettings}
          />
        </div>
      ) : null}
      {shortcuts ? (
        <div
          className="col-start-1 mt-4 @min-[68rem]/draft-hero:hidden"
          data-draft-hero-hints="shortcuts"
        >
          {shortcuts}
        </div>
      ) : null}
      {shortcuts ? (
        <aside
          className="col-start-2 row-span-2 row-start-2 hidden self-start @min-[68rem]/draft-hero:block"
          data-draft-hero-hints="shortcuts-aside"
        >
          {shortcuts}
        </aside>
      ) : null}
    </>
  );
}

function CardHeader({
  icon,
  title,
  action,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly action?: ReactNode;
}) {
  return (
    <div className="mb-4 flex items-center justify-between gap-3">
      <h3 className="inline-flex items-center gap-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        {icon}
        {title}
      </h3>
      {action}
    </div>
  );
}

function ShortcutsCard({
  hints,
  onOpenKeybindings,
}: {
  readonly hints: ReadonlyArray<DraftHeroKeybindingHint>;
  readonly onOpenKeybindings?: (() => void) | undefined;
}) {
  return (
    <section className={CARD_CLASS} aria-label="Keyboard shortcuts">
      <CardHeader
        icon={<KeyboardIcon className="size-3.5" aria-hidden />}
        title="Shortcuts"
        action={
          onOpenKeybindings ? (
            <CardLink onClick={onOpenKeybindings}>All shortcuts</CardLink>
          ) : undefined
        }
      />
      <ul
        data-draft-hero-keybindings="true"
        // Two columns under the composer once the pane has room; one column
        // in the narrow aside beside it.
        className="grid grid-cols-1 gap-x-6 gap-y-2.5 @min-[36rem]/draft-hero:grid-cols-2 @min-[68rem]/draft-hero:grid-cols-1"
      >
        {hints.map((hint) => (
          <li key={hint.command} className="flex items-center justify-between gap-3">
            <span className="truncate text-foreground/85">{hint.label}</span>
            <kbd className="pointer-events-none inline-flex h-6 min-w-6 shrink-0 select-none items-center justify-center gap-1 rounded-md bg-muted px-2 font-medium font-sans text-xs text-foreground/80">
              {hint.shortcut}
            </kbd>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ProjectCard({
  project,
  defaultModelControl,
  onOpenProjectSettings,
}: {
  readonly project: DraftHeroProjectSummary;
  readonly defaultModelControl?: ReactNode;
  readonly onOpenProjectSettings?: (() => void) | undefined;
}) {
  return (
    <section className={CARD_CLASS} aria-label="Project settings">
      <CardHeader
        icon={<SettingsIcon className="size-3.5" aria-hidden />}
        title="Project settings"
        action={
          onOpenProjectSettings ? (
            <CardLink onClick={onOpenProjectSettings}>Edit</CardLink>
          ) : undefined
        }
      />
      <dl
        data-draft-hero-project="true"
        className="grid grid-cols-2 gap-x-6 gap-y-4 @min-[36rem]/draft-hero:grid-cols-[minmax(0,1.6fr)_minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)]"
      >
        <ProjectFact icon={<FolderIcon className="size-3.5" aria-hidden />} label="Folder">
          <StartTruncatedPath path={project.folder} className="font-mono text-xs" />
        </ProjectFact>
        <ProjectFact
          icon={
            project.harnessDriverKind ? (
              <ProviderInstanceIcon
                driverKind={project.harnessDriverKind}
                displayName={project.harnessLabel ?? project.harnessDriverKind}
                iconClassName="size-3.5"
              />
            ) : null
          }
          label="Default model"
          overridden={project.overridden.includes("model")}
        >
          {/*
            Model name on its own line (truncating), harness on a small muted
            line under it: the card's 4-column cell is ~11rem wide, so "Claude
            Fable 5.1 via Claude" never fits side by side and one of the two
            used to wrap or lose its space. With a control, the picker trigger
            takes the first line.
          */}
          <span className="flex min-w-0 flex-1 flex-col">
            {defaultModelControl ? (
              defaultModelControl
            ) : project.modelLabel ? (
              <span className="truncate">{project.modelLabel}</span>
            ) : (
              <span className="text-muted-foreground/70">No default model</span>
            )}
            {project.harnessLabel ? (
              <span className="truncate text-xs text-muted-foreground/70">
                via {project.harnessLabel}
              </span>
            ) : null}
          </span>
        </ProjectFact>
        <ProjectFact
          icon={<ShieldIcon className="size-3.5" aria-hidden />}
          label="Mode"
          overridden={project.overridden.includes("runtimeMode")}
        >
          {project.runtimeModeLabel}
        </ProjectFact>
        <ProjectFact
          icon={<GitBranchIcon className="size-3.5" aria-hidden />}
          label="Workspace"
          overridden={project.overridden.includes("workspace")}
        >
          {project.workspaceLabel}
        </ProjectFact>
      </dl>
    </section>
  );
}

function CardLink({
  onClick,
  children,
}: {
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-sm text-xs text-muted-foreground/80 transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
    >
      {children}
    </button>
  );
}

function ProjectFact({
  icon,
  label,
  overridden = false,
  children,
}: {
  readonly icon?: ReactNode;
  readonly label: string;
  readonly overridden?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <dt className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        {icon}
        {label}
        {overridden ? (
          <Tooltip>
            <TooltipTrigger
              render={<span className="size-1.5 rounded-full bg-foreground/40" aria-hidden />}
            />
            <TooltipPopup side="top">Set for this project</TooltipPopup>
          </Tooltip>
        ) : null}
      </dt>
      <dd
        className={cn(
          "flex min-w-0 items-center text-foreground/85",
          overridden && "text-foreground",
        )}
      >
        {children}
      </dd>
    </div>
  );
}
