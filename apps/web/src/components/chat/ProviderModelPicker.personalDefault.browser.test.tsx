import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type ModelCapabilities,
  type ModelSelection,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import type { ModelFavorite } from "@t3tools/contracts/settings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { useState, useSyncExternalStore } from "react";
import type { ModelCombo } from "./personalDefault";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

// exowatt: personal-default. Saved combos and the default live in server settings; the test keeps
// them here and runs the real favorites patch logic over them.
const state = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let snapshot = {
    favorites: [] as ReadonlyArray<ModelFavorite>,
    selection: null as ModelSelection | null,
    personal: false,
  };
  return {
    setup() {
      snapshot = { favorites: [], selection: null, personal: false };
    },
    get snapshot() {
      return snapshot;
    },
    set(next: Partial<typeof snapshot>) {
      snapshot = { ...snapshot, ...next };
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

const useSnapshot = () => useSyncExternalStore(state.subscribe, () => state.snapshot);

vi.mock(import("~/hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentModelPreferences: () => ({
    favorites: useSnapshot().favorites,
    providerModelPreferences: {},
  }),
  useUpdateEnvironmentModelPreferences: () => async (patch: ServerSettingsPatch) => {
    state.set({
      favorites:
        applyServerSettingsPatch(
          { ...DEFAULT_SERVER_SETTINGS, favorites: [...state.snapshot.favorites] },
          patch,
        ).favorites ?? [],
    });
    return undefined;
  },
}));

vi.mock(import("./personalDefault"), async (original) => ({
  ...(await original()),
  useOrgDefaultModel: () => null,
  useDefaultModel: () => {
    const snapshot = useSnapshot();
    return {
      selection: snapshot.selection,
      orgDefault: null,
      personal: snapshot.personal,
      setDefault: (combo: ModelCombo) =>
        state.set({
          selection: {
            instanceId: combo.instanceId,
            model: combo.model,
            ...(combo.options?.length ? { options: [...combo.options] } : {}),
          },
          personal: true,
        }),
      clearDefault: () => state.set({ selection: null, personal: false }),
    };
  },
}));

import { render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ComposerEffortColumn } from "./ComposerModelEffort";
import { PHI_THINKING_OPTION_ID, phiTierLabel } from "./phiSimplePicker";
import { ProviderModelPicker } from "./ProviderModelPicker";
import type { TraitsSelectionInput } from "./TraitsPicker";

const phi = ProviderInstanceId.make("phi");
const thinking: ModelCapabilities = {
  optionDescriptors: [
    {
      id: PHI_THINKING_OPTION_ID,
      label: "Thinking",
      type: "select",
      role: "reasoning",
      options: ["low", "medium", "high"].map((id) => ({
        id,
        label: phiTierLabel(id),
        ...(id === "high" ? { isDefault: true } : {}),
      })),
    },
  ],
};
const phiProvider: ServerProvider = {
  instanceId: phi,
  driver: ProviderDriverKind.make("phi"),
  displayName: "Phi",
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-12T00:00:00.000Z",
  models: [
    { slug: "exowatt/opus", name: "Opus", isCustom: false, capabilities: thinking },
    { slug: "exowatt/sol", name: "Sol", isCustom: false, capabilities: thinking },
  ],
  slashCommands: [],
  skills: [],
};
const entries = deriveProviderInstanceEntries([phiProvider]);
const options = new Map(entries.map((entry) => [entry.instanceId, entry.models]));

function Picker() {
  const [selection, setSelection] = useState<{ model: string; level: string | null }>({
    model: "exowatt/opus",
    level: null,
  });
  const traits: TraitsSelectionInput = {
    provider: phiProvider.driver,
    instanceId: phi,
    models: phiProvider.models,
    model: selection.model,
    modelOptions:
      selection.level === null ? [] : [{ id: PHI_THINKING_OPTION_ID, value: selection.level }],
    planModeEnabled: false,
    onModelOptionsChange: (next) => {
      const level = next?.find((option) => option.id === PHI_THINKING_OPTION_ID)?.value;
      setSelection((current) => ({
        ...current,
        level: typeof level === "string" ? level : null,
      }));
    },
  };
  return (
    <>
      <output aria-label="Selection">{`${selection.model}@${selection.level ?? "default"}`}</output>
      <ProviderModelPicker
        environmentId={EnvironmentId.make("primary")}
        activeInstanceId={phi}
        model={selection.model}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={options}
        effortColumn={<ComposerEffortColumn traits={traits} />}
        onInstanceModelChange={(_instanceId, model) =>
          setSelection((current) => ({ ...current, model }))
        }
        onComboSelect={(_instanceId, model, picked) => {
          const level = picked.find((option) => option.id === PHI_THINKING_OPTION_ID)?.value;
          setSelection({ model, level: typeof level === "string" ? level : null });
        }}
      />
    </>
  );
}

it("saves the model at its effort, picks the saved combo back, and makes it the default", async () => {
  state.setup();
  await using screen = await render(<Picker />);
  const selection = screen.getByRole("status", { name: "Selection" });
  const trigger = page.getByRole("button", { name: /^Opus/ });
  await trigger.click();
  const levels = page.getByRole("radiogroup", { name: "Thinking" });
  await levels.getByRole("radio", { name: /^Low/ }).click();
  await expect.element(selection).toHaveTextContent("exowatt/opus@low");

  await page.getByRole("button", { name: "Save Opus · Low to favorites" }).click();
  expect(state.snapshot.favorites).toEqual([
    { provider: phi, model: "exowatt/opus", options: [{ id: "thinkingLevel", value: "low" }] },
  ]);
  const saved = page.getByRole("button", { name: "Remove Opus · Low from favorites" });
  await expect.element(saved).toHaveAttribute("aria-pressed", "true");
  await expect.element(saved).toHaveTextContent("Saved");
  // The row star still marks the model alone.
  await expect
    .element(page.getByRole("option", { name: /^Opus/ }).getByRole("button"))
    .toHaveAttribute("aria-label", "Add to favorites");

  await page.getByRole("button", { name: "Set Opus · Low as default for new threads" }).click();
  expect(state.snapshot.selection).toEqual({
    instanceId: phi,
    model: "exowatt/opus",
    options: [{ id: "thinkingLevel", value: "low" }],
  });
  await expect
    .element(page.getByRole("button", { name: /as default for new threads/ }))
    .not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Clear default" })).toBeVisible();

  // Another level is not the default; the saved combo, listed in Favorites with its effort and
  // the Default tag, picks the model and its effort back.
  await levels.getByRole("radio", { name: /^High/ }).click();
  await expect.element(selection).toHaveTextContent("exowatt/opus@high");
  await expect
    .element(page.getByRole("button", { name: "Set Opus · High as default for new threads" }))
    .toBeVisible();
  await page.getByRole("button", { name: "Favorites", exact: true }).click();
  const combo = page.getByRole("option", { name: /Opus · Low/ });
  await expect.element(combo.getByText("Default", { exact: true })).toBeVisible();
  await combo.click();
  await expect.element(selection).toHaveTextContent("exowatt/opus@low");

  await trigger.click();
  await page.getByRole("button", { name: "Clear default" }).click();
  expect(state.snapshot.selection).toBeNull();
  await page.getByRole("button", { name: "Favorites", exact: true }).click();
  await page
    .getByRole("option", { name: /Opus · Low/ })
    .getByRole("button")
    .click();
  expect(state.snapshot.favorites).toEqual([]);
});
