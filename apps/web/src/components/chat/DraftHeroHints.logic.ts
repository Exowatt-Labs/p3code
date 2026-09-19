import type {
  KeybindingCommand,
  ModelSelection,
  ProviderDriverKind,
  ProviderInstanceId,
  ResolvedKeybindingsConfig,
  RuntimeMode,
  ThreadEnvMode,
} from "@t3tools/contracts";
import type { ProjectSettingSource } from "@t3tools/shared/projectSettings";

import { shortcutLabelForCommand } from "../../keybindings";
import { getTriggerDisplayModelName, type ModelEsque } from "./providerIconUtils";
import { runtimeModeConfig } from "./runtimeModeConfig";

/**
 * The shortcuts worth teaching on the empty new-thread screen, in display
 * order. Labels are resolved from the user's effective keybindings so a rebind
 * shows up here too; a command with no binding is simply dropped.
 */
export const DRAFT_HERO_KEYBINDING_HINTS: ReadonlyArray<{
  readonly command: KeybindingCommand;
  readonly label: string;
}> = [
  { command: "chat.new", label: "New thread" },
  { command: "modelPicker.toggle", label: "Model picker" },
  { command: "commandPalette.toggle", label: "Command palette" },
  { command: "composer.mode", label: "Runtime mode" },
  { command: "composer.workspace", label: "Workspace" },
  { command: "sidebar.toggle", label: "Toggle sidebar" },
  { command: "terminal.toggle", label: "Terminal" },
  { command: "diff.toggle", label: "Diff" },
  { command: "thread.previous", label: "Previous thread" },
  { command: "thread.next", label: "Next thread" },
  { command: "settings.open", label: "Settings" },
];

export interface DraftHeroKeybindingHint {
  readonly command: KeybindingCommand;
  readonly label: string;
  readonly shortcut: string;
}

export function buildDraftHeroKeybindingHints(
  keybindings: ResolvedKeybindingsConfig,
  platform?: string,
): ReadonlyArray<DraftHeroKeybindingHint> {
  const hints: DraftHeroKeybindingHint[] = [];
  for (const hint of DRAFT_HERO_KEYBINDING_HINTS) {
    const shortcut = shortcutLabelForCommand(keybindings, hint.command, platform);
    if (shortcut === null) continue;
    hints.push({ command: hint.command, label: hint.label, shortcut });
  }
  return hints;
}

export interface DraftHeroProviderEntryLike {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
  readonly displayName: string;
  readonly models: ReadonlyArray<ModelEsque>;
}

export interface DraftHeroProjectSummaryInput {
  readonly workspaceRoot: string;
  readonly defaultModelSelection: ModelSelection | null | undefined;
  readonly defaultRuntimeMode: RuntimeMode;
  readonly defaultThreadEnvMode: ThreadEnvMode;
  readonly sources: Readonly<
    Record<
      "defaultModelSelection" | "defaultRuntimeMode" | "defaultThreadEnvMode",
      ProjectSettingSource
    >
  >;
  readonly providerEntries: ReadonlyArray<DraftHeroProviderEntryLike>;
}

export interface DraftHeroProjectSummary {
  readonly folder: string;
  /** Human model name when the catalog knows the slug; the raw slug otherwise. */
  readonly modelLabel: string | null;
  /** Provider instance display name ("Claude Code", "Phi", …). */
  readonly harnessLabel: string | null;
  readonly harnessDriverKind: ProviderDriverKind | null;
  readonly runtimeModeLabel: string;
  readonly workspaceLabel: string;
  /** Which values the project overrides, for the "project override" affordance. */
  readonly overridden: ReadonlyArray<"model" | "runtimeMode" | "workspace">;
}

export function resolveDraftHeroWorkspaceLabel(mode: ThreadEnvMode): string {
  return mode === "worktree" ? "New worktree per thread" : "Current checkout";
}

export function resolveDraftHeroProjectSummary(
  input: DraftHeroProjectSummaryInput,
): DraftHeroProjectSummary {
  const selection = input.defaultModelSelection ?? null;
  const providerEntry = selection
    ? (input.providerEntries.find((entry) => entry.instanceId === selection.instanceId) ?? null)
    : null;
  const model = selection
    ? (providerEntry?.models.find((candidate) => candidate.slug === selection.model) ?? null)
    : null;

  const overridden: Array<"model" | "runtimeMode" | "workspace"> = [];
  if (input.sources.defaultModelSelection === "project") overridden.push("model");
  if (input.sources.defaultRuntimeMode === "project") overridden.push("runtimeMode");
  if (input.sources.defaultThreadEnvMode === "project") overridden.push("workspace");

  return {
    folder: input.workspaceRoot,
    modelLabel: selection ? (model ? getTriggerDisplayModelName(model) : selection.model) : null,
    harnessLabel: providerEntry?.displayName ?? null,
    harnessDriverKind: providerEntry?.driverKind ?? null,
    runtimeModeLabel: runtimeModeConfig[input.defaultRuntimeMode].label,
    workspaceLabel: resolveDraftHeroWorkspaceLabel(input.defaultThreadEnvMode),
    overridden,
  };
}
