import type { ResolvedKeybindingsConfig } from "@t3tools/contracts";
import { FolderIcon, KeyboardIcon, SettingsIcon, ShieldIcon, GitBranchIcon } from "lucide-react";
import { type ReactNode, useMemo } from "react";

import { cn } from "~/lib/utils";
import { StartTruncatedPath } from "../StartTruncatedPath";
import { Kbd } from "../ui/kbd";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  buildDraftHeroKeybindingHints,
  type DraftHeroProjectSummary,
} from "./DraftHeroHints.logic";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

interface DraftHeroHintsProps {
  readonly keybindings: ResolvedKeybindingsConfig;
  /** Null while no project is selected: only the shortcut strip renders. */
  readonly project: DraftHeroProjectSummary | null;
  readonly onOpenProjectSettings?: (() => void) | undefined;
  readonly onOpenKeybindings?: (() => void) | undefined;
}

/**
 * Orientation strip under the empty new-thread composer: the shortcuts a
 * newcomer needs first, and what the selected project will do with the prompt
 * (where it runs, which model and harness answer, how much it may do on its own).
 */
export function DraftHeroHints({
  keybindings,
  project,
  onOpenProjectSettings,
  onOpenKeybindings,
}: DraftHeroHintsProps) {
  const hints = useMemo(() => buildDraftHeroKeybindingHints(keybindings), [keybindings]);

  return (
    <div
      data-draft-hero-hints="true"
      className="pointer-events-auto mx-auto flex w-full max-w-3xl flex-col gap-3 px-1 text-muted-foreground text-xs"
    >
      {project ? (
        <dl
          data-draft-hero-project="true"
          className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5"
        >
          <ProjectFact
            icon={<FolderIcon className="size-3.5 shrink-0" aria-hidden />}
            label="Folder"
          >
            <StartTruncatedPath path={project.folder} className="max-w-64 font-mono text-[11px]" />
          </ProjectFact>
          {project.modelLabel ? (
            <ProjectFact
              icon={
                project.harnessDriverKind ? (
                  <ProviderInstanceIcon
                    driverKind={project.harnessDriverKind}
                    displayName={project.harnessLabel ?? project.harnessDriverKind}
                    iconClassName="size-3.5 shrink-0"
                  />
                ) : null
              }
              label="Default model"
              overridden={project.overridden.includes("model")}
            >
              <span className="truncate">{project.modelLabel}</span>
              {project.harnessLabel ? (
                <span className="text-muted-foreground/60"> via {project.harnessLabel}</span>
              ) : null}
            </ProjectFact>
          ) : (
            <ProjectFact label="Default model">
              <span className="text-muted-foreground/60">Choose in the composer</span>
            </ProjectFact>
          )}
          <ProjectFact
            icon={<ShieldIcon className="size-3.5 shrink-0" aria-hidden />}
            label="Mode"
            overridden={project.overridden.includes("runtimeMode")}
          >
            {project.runtimeModeLabel}
          </ProjectFact>
          <ProjectFact
            icon={<GitBranchIcon className="size-3.5 shrink-0" aria-hidden />}
            label="Workspace"
            overridden={project.overridden.includes("workspace")}
          >
            {project.workspaceLabel}
          </ProjectFact>
          {onOpenProjectSettings ? (
            <button
              type="button"
              onClick={onOpenProjectSettings}
              className="inline-flex items-center gap-1 rounded-sm text-muted-foreground/70 transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            >
              <SettingsIcon className="size-3.5" aria-hidden />
              Project settings
            </button>
          ) : null}
        </dl>
      ) : null}

      {hints.length > 0 ? (
        <ul
          data-draft-hero-keybindings="true"
          aria-label="Keyboard shortcuts"
          className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5"
        >
          {hints.map((hint) => (
            <li key={hint.command} className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <Kbd className="h-4.5 min-w-0 rounded-sm bg-muted/70 px-1.5 text-[10px] text-muted-foreground">
                {hint.shortcut}
              </Kbd>
              <span>{hint.label}</span>
            </li>
          ))}
          {onOpenKeybindings ? (
            <li>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      onClick={onOpenKeybindings}
                      aria-label="All keyboard shortcuts"
                      className="inline-flex items-center rounded-sm text-muted-foreground/70 transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  }
                >
                  <KeyboardIcon className="size-3.5" aria-hidden />
                </TooltipTrigger>
                <TooltipPopup side="top">All keyboard shortcuts</TooltipPopup>
              </Tooltip>
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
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
    <div className="inline-flex min-w-0 items-center gap-1.5">
      {icon}
      <dt className="sr-only">{label}</dt>
      <dd className={cn("inline-flex min-w-0 items-center", overridden && "text-foreground/80")}>
        {children}
      </dd>
      {overridden ? (
        <Tooltip>
          <TooltipTrigger
            render={<span className="size-1.5 rounded-full bg-foreground/40" aria-hidden />}
          />
          <TooltipPopup side="top">Set for this project</TooltipPopup>
        </Tooltip>
      ) : null}
    </div>
  );
}
