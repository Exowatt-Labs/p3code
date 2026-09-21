import type { ResolvedKeybindingsConfig } from "@t3tools/contracts";
import { FolderIcon, KeyboardIcon, SettingsIcon, ShieldIcon, GitBranchIcon } from "lucide-react";
import { type ReactNode, useMemo } from "react";

import { cn } from "~/lib/utils";
import { StartTruncatedPath } from "../StartTruncatedPath";
import { Kbd } from "../ui/kbd";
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
  readonly onOpenProjectSettings?: (() => void) | undefined;
  readonly onOpenKeybindings?: (() => void) | undefined;
}

const CARD_CLASS =
  "rounded-2xl border border-border/70 bg-card/75 p-5 text-sm shadow-xs backdrop-blur-md";

/**
 * Orientation cards around the empty new-thread composer. Rendered inside the
 * composer stack (position: relative): the project card sits under the
 * composer, the shortcuts card stands beside it on wide panes and drops under
 * the project card otherwise.
 */
export function DraftHeroHints({
  keybindings,
  project,
  onOpenProjectSettings,
  onOpenKeybindings,
}: DraftHeroHintsProps) {
  const hints = useMemo(() => buildDraftHeroKeybindingHints(keybindings), [keybindings]);
  const shortcuts =
    hints.length > 0 ? <ShortcutsCard hints={hints} onOpenKeybindings={onOpenKeybindings} /> : null;

  return (
    <div data-draft-hero-hints="true" className="pointer-events-auto text-muted-foreground">
      {shortcuts ? (
        <aside className="absolute top-0 left-full ml-5 hidden w-64 2xl:block">{shortcuts}</aside>
      ) : null}
      <div className="absolute inset-x-0 top-full flex flex-col gap-4 pt-5">
        {project ? (
          <ProjectCard project={project} onOpenProjectSettings={onOpenProjectSettings} />
        ) : null}
        {shortcuts ? <div className="2xl:hidden">{shortcuts}</div> : null}
      </div>
    </div>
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
        className="grid grid-cols-1 gap-x-6 gap-y-2.5 sm:grid-cols-2 2xl:grid-cols-1"
      >
        {hints.map((hint) => (
          <li key={hint.command} className="flex items-center justify-between gap-3">
            <span className="truncate text-foreground/85">{hint.label}</span>
            <Kbd className="h-6 min-w-6 shrink-0 rounded-md bg-muted px-2 text-xs text-foreground/80">
              {hint.shortcut}
            </Kbd>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ProjectCard({
  project,
  onOpenProjectSettings,
}: {
  readonly project: DraftHeroProjectSummary;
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
        className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)]"
      >
        <ProjectFact icon={<FolderIcon className="size-3.5" aria-hidden />} label="Folder">
          <StartTruncatedPath path={project.folder} className="font-mono text-[13px]" />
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
          {project.modelLabel ? (
            <>
              <span className="truncate">{project.modelLabel}</span>
              {project.harnessLabel ? (
                <span className="text-muted-foreground/70"> via {project.harnessLabel}</span>
              ) : null}
            </>
          ) : (
            <span className="text-muted-foreground/70">No default model</span>
          )}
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
