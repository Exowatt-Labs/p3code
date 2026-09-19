import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import {
  compileResolvedKeybindingsConfig,
  DEFAULT_RESOLVED_KEYBINDINGS,
  mergeWithDefaultKeybindings,
} from "@t3tools/shared/keybindings";
import { describe, expect, it } from "vite-plus/test";

import {
  buildDraftHeroKeybindingHints,
  DRAFT_HERO_KEYBINDING_HINTS,
  resolveDraftHeroProjectSummary,
} from "./DraftHeroHints.logic";

const MAC = "MacIntel";
const LINUX = "Linux x86_64";

describe("buildDraftHeroKeybindingHints", () => {
  it("resolves the default bindings for every advertised command", () => {
    const hints = buildDraftHeroKeybindingHints(DEFAULT_RESOLVED_KEYBINDINGS, MAC);
    expect(hints.map((hint) => hint.command)).toEqual(
      DRAFT_HERO_KEYBINDING_HINTS.map((hint) => hint.command),
    );
    const byCommand = new Map(hints.map((hint) => [hint.command, hint.shortcut]));
    // Two defaults bind chat.new; the label follows the app-wide rule that the
    // later rule is the effective one.
    expect(byCommand.get("chat.new")).toBe("⇧⌘O");
    expect(byCommand.get("modelPicker.toggle")).toBe("⇧⌘M");
    expect(byCommand.get("commandPalette.toggle")).toBe("⌘K");
    expect(byCommand.get("settings.open")).toBe("⌘,");
  });

  it("uses platform modifier names off macOS", () => {
    const hints = buildDraftHeroKeybindingHints(DEFAULT_RESOLVED_KEYBINDINGS, LINUX);
    expect(hints.find((hint) => hint.command === "chat.new")?.shortcut).toBe("Ctrl+Shift+O");
  });

  it("follows the user's rebinds and drops commands they unbound", () => {
    const keybindings = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "mod+t", command: "chat.new", when: "!terminalFocus" },
      ]),
    ).filter((binding) => binding.command !== "sidebar.toggle");
    const hints = buildDraftHeroKeybindingHints(keybindings, MAC);
    expect(hints.find((hint) => hint.command === "chat.new")?.shortcut).toBe("⌘T");
    expect(hints.some((hint) => hint.command === "sidebar.toggle")).toBe(false);
  });
});

describe("resolveDraftHeroProjectSummary", () => {
  const claude = "claude-code" as ProviderInstanceId;
  const providerEntries = [
    {
      instanceId: claude,
      driverKind: "claudeAgent" as ProviderDriverKind,
      displayName: "Claude Code",
      models: [{ slug: "claude-fable-5-1", name: "Claude Fable 5.1", shortName: "Fable 5.1" }],
    },
  ];
  const environmentSources = {
    defaultModelSelection: "environment",
    defaultRuntimeMode: "environment",
    defaultThreadEnvMode: "environment",
  } as const;

  it("names the model and harness from the provider catalog", () => {
    const summary = resolveDraftHeroProjectSummary({
      workspaceRoot: "/Users/me/src/app",
      defaultModelSelection: { instanceId: claude, model: "claude-fable-5-1" },
      defaultRuntimeMode: "approval-required",
      defaultThreadEnvMode: "worktree",
      sources: environmentSources,
      providerEntries,
    });
    expect(summary).toEqual({
      folder: "/Users/me/src/app",
      modelLabel: "Fable 5.1",
      harnessLabel: "Claude Code",
      harnessDriverKind: "claudeAgent",
      runtimeModeLabel: "Supervised",
      workspaceLabel: "New worktree per thread",
      overridden: [],
    });
  });

  it("falls back to the raw slug for a model the catalog does not list", () => {
    const summary = resolveDraftHeroProjectSummary({
      workspaceRoot: "/repo",
      defaultModelSelection: { instanceId: claude, model: "some-custom-model" },
      defaultRuntimeMode: "full-access",
      defaultThreadEnvMode: "local",
      sources: environmentSources,
      providerEntries,
    });
    expect(summary.modelLabel).toBe("some-custom-model");
    expect(summary.harnessLabel).toBe("Claude Code");
    expect(summary.runtimeModeLabel).toBe("Full access");
    expect(summary.workspaceLabel).toBe("Current checkout");
  });

  it("reports which values the project overrides and tolerates no model", () => {
    const summary = resolveDraftHeroProjectSummary({
      workspaceRoot: "/repo",
      defaultModelSelection: null,
      defaultRuntimeMode: "auto",
      defaultThreadEnvMode: "local",
      sources: {
        defaultModelSelection: "environment",
        defaultRuntimeMode: "project",
        defaultThreadEnvMode: "project",
      },
      providerEntries,
    });
    expect(summary.modelLabel).toBeNull();
    expect(summary.harnessLabel).toBeNull();
    expect(summary.overridden).toEqual(["runtimeMode", "workspace"]);
  });
});
