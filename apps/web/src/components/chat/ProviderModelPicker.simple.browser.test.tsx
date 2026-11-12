import {
  type ManagedPhiModelPicker,
  type ModelCapabilities,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { PHI_THINKING_OPTION_ID, phiThinkingLevel, type PhiSimplePicker } from "./phiSimplePicker";
import { ProviderModelPicker } from "./ProviderModelPicker";

// exowatt: the organization's simple Phi picker (`limits.providers.phiModelPicker`).
const phi = ProviderInstanceId.make("phi");
// Phi's levels, its default marked as the server marks it under the simple picker.
const thinking: ModelCapabilities = {
  optionDescriptors: [
    {
      id: PHI_THINKING_OPTION_ID,
      label: "Thinking",
      type: "select",
      role: "reasoning",
      options: ["off", "low", "medium", "high", "max"].map((id) => ({
        id,
        label: id,
        ...(id === "high" ? { isDefault: true } : {}),
      })),
    },
  ],
};
const provider = (
  driver: string,
  displayName: string,
  models: ReadonlyArray<readonly [string, string, ModelCapabilities?]>,
): ServerProvider => ({
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
  displayName,
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-11T00:00:00.000Z",
  models: models.map(([slug, name, capabilities]) => ({
    slug,
    name,
    isCustom: false,
    capabilities: capabilities ?? null,
  })),
  slashCommands: [],
  skills: [],
});
const phiProvider = provider("phi", "Phi", [
  ["default", "Phi default"],
  ["exowatt/opus", "Claude Opus 5.5 exowatt", thinking],
  ["exowatt/sol", "GPT-6 Sol (Bedrock Mantle)", thinking],
  ["exowatt/fable", "Claude Fable 5 exowatt", thinking],
  ["exowatt/kimi", "Kimi K3"],
]);
const entries = deriveProviderInstanceEntries([
  phiProvider,
  provider("claudeAgent", "Claude", [["claude-opus-5-5", "Claude Opus 5.5"]]),
  provider("codex", "Codex", [["gpt-6", "GPT-6"]]),
]);
const options = new Map(entries.map((entry) => [entry.instanceId, entry.models]));
const levels = { low: "low", medium: "medium", high: "high", max: "max" };
// The organization's tiers, High then Max, each with its own models.
const picker: ManagedPhiModelPicker = {
  efforts: ["high", "max"],
  models: [
    { slug: "exowatt/opus", label: "Opus", vendor: "anthropic", efforts: levels },
    { slug: "exowatt/sol", label: "Sol", vendor: "openai", efforts: { ...levels, max: "xhigh" } },
    { slug: "exowatt/fable", label: "Fable", vendor: "anthropic", efforts: levels },
    { slug: "exowatt/kimi", label: "Kimi", vendor: null, efforts: null },
  ],
  tiers: [
    { effort: "high", models: ["exowatt/opus", "exowatt/sol"] },
    { effort: "max", models: ["exowatt/fable", "exowatt/opus", "exowatt/kimi"] },
  ],
};

function Picker(props: { simple: boolean }) {
  // No level picked yet: the model runs at its default.
  const [selection, setSelection] = useState<{ model: string; level: string | null }>({
    model: "exowatt/opus",
    level: null,
  });
  const simple: PhiSimplePicker = {
    picker,
    allowedDrivers: [ProviderDriverKind.make("phi"), ProviderDriverKind.make("claudeAgent")],
    thinkingLevel: phiThinkingLevel({
      provider: phiProvider.driver,
      instanceId: phi,
      models: phiProvider.models,
      model: selection.model,
      modelOptions:
        selection.level === null ? [] : [{ id: PHI_THINKING_OPTION_ID, value: selection.level }],
      planModeEnabled: false,
    }),
    onSelect: (_instanceId, model, level) =>
      setSelection((current) => ({ model, level: level ?? current.level })),
  };
  return (
    <>
      <output aria-label="Selection">{`${selection.model}@${selection.level ?? "default"}`}</output>
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={phi}
        model={selection.model}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={options}
        triggerSuffix={<span>effort glyph</span>}
        onInstanceModelChange={(_instanceId, model) =>
          setSelection((current) => ({ ...current, model }))
        }
        {...(props.simple ? { phiSimplePicker: simple } : {})}
      />
    </>
  );
}

/** Top to bottom, as the list lays them out. */
const inOrder = (selector: string, read: (element: HTMLElement) => string | null) =>
  Array.from(document.querySelectorAll<HTMLElement>(selector))
    .toSorted((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
    .map(read);
const tierHeadings = () => inOrder("[data-model-picker-tier]", (heading) => heading.textContent);

it("lists the organization's tiers, each with its own models, and picks a model with its tier", async () => {
  await using screen = await render(<Picker simple />);
  const selection = screen.getByRole("status", { name: "Selection" });
  // The trigger names the model and the tier it runs at, picked or not; the tier stands in for
  // the effort suffix.
  await expect.element(selection).toHaveTextContent("exowatt/opus@default");
  const trigger = screen.getByRole("button", { name: "Opus · High", exact: true });
  await expect.element(trigger).toBeVisible();
  await expect.element(screen.getByText("effort glyph")).not.toBeInTheDocument();

  await trigger.click();
  await expect.poll(tierHeadings).toEqual(["High", "Max"]);
  await expect
    .poll(() => inOrder('[role="option"]', (option) => option.getAttribute("aria-label")))
    .toEqual(["Opus, High", "Sol, High", "Fable, Max", "Opus, Max", "Kimi, Max"]);
  // The tiers replace Phi's own list, versioned names and its default included.
  await expect.element(page.getByText("Claude Opus 5.5 exowatt")).not.toBeInTheDocument();
  await expect.element(page.getByText("Phi default")).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("option", { name: "Opus, High" }))
    .toHaveAttribute("data-selected");
  await expect
    .element(page.getByRole("option", { name: "Opus, Max" }))
    .not.toHaveAttribute("data-selected");
  // The rail offers only what the policy allows.
  await expect.element(page.getByRole("button", { name: "Claude", exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Codex", exact: true }))
    .not.toBeInTheDocument();

  await page.getByRole("option", { name: "Fable, Max" }).click();
  await expect.element(selection).toHaveTextContent("exowatt/fable@max");
  await expect.element(page.getByPlaceholder("Search models...")).not.toBeInTheDocument();
  const fable = screen.getByRole("button", { name: "Fable · Max", exact: true });
  await expect.element(fable).toBeVisible();

  // Search keeps the tiers and filters by label; a model without effort leaves it as it is.
  await fable.click();
  await expect
    .element(page.getByRole("option", { name: "Fable, Max" }))
    .toHaveAttribute("data-selected");
  await userEvent.keyboard("o");
  await expect.poll(tierHeadings).toEqual(["High", "Max"]);
  await expect.element(page.getByRole("option", { name: "Sol, High" })).toBeVisible();
  await expect.element(page.getByRole("option", { name: "Fable, Max" })).not.toBeInTheDocument();
  await userEvent.keyboard("{Backspace}ki");
  await expect.element(page.getByRole("option", { name: "Kimi, Max" })).toBeVisible();
  await expect.element(page.getByRole("option", { name: "Opus, High" })).not.toBeInTheDocument();
  await userEvent.keyboard("{Enter}");
  await expect.element(selection).toHaveTextContent("exowatt/kimi@max");
  await expect.element(screen.getByRole("button", { name: "Kimi", exact: true })).toBeVisible();
});

it("keeps the regular picker without a simple picker in the policy", async () => {
  await using screen = await render(<Picker simple={false} />);
  const trigger = screen.getByRole("button", { name: "Claude Opus 5.5 exowatt", exact: true });
  await expect.element(screen.getByText("effort glyph")).toBeVisible();

  await trigger.click();
  await expect
    .element(page.getByRole("option", { name: /Claude Opus 5\.5 exowatt/ }))
    .toBeVisible();
  await expect.element(page.getByRole("option", { name: /Phi default/ })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Codex", exact: true })).toBeVisible();
  expect(tierHeadings()).toEqual([]);

  await page.getByRole("option", { name: /Kimi K3/ }).click();
  await expect
    .element(screen.getByRole("status", { name: "Selection" }))
    .toHaveTextContent("exowatt/kimi@default");
});
