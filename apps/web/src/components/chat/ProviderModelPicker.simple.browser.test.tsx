import {
  type ManagedPhiModelPicker,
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
import type { PhiSimplePicker } from "./phiSimplePicker";
import { ProviderModelPicker } from "./ProviderModelPicker";

// exowatt: the organization's simple Phi picker (`limits.providers.phiModelPicker`).
const phi = ProviderInstanceId.make("phi");
const provider = (
  driver: string,
  displayName: string,
  models: ReadonlyArray<readonly [string, string]>,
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
  models: models.map(([slug, name]) => ({ slug, name, isCustom: false, capabilities: null })),
  slashCommands: [],
  skills: [],
});
const entries = deriveProviderInstanceEntries([
  provider("phi", "Phi", [
    ["default", "Phi default"],
    ["exowatt/opus", "Claude Opus 5.5 exowatt"],
    ["exowatt/sol", "GPT-6 Sol (Bedrock Mantle)"],
    ["exowatt/kimi", "Kimi K3"],
  ]),
  provider("claudeAgent", "Claude", [["claude-opus-5-5", "Claude Opus 5.5"]]),
  provider("codex", "Codex", [["gpt-6", "GPT-6"]]),
]);
const options = new Map(entries.map((entry) => [entry.instanceId, entry.models]));
const tiers = { low: "low", medium: "medium", high: "high", max: "max" };
const picker: ManagedPhiModelPicker = {
  efforts: ["low", "medium", "high", "max"],
  models: [
    { slug: "exowatt/opus", label: "Opus", vendor: "anthropic", efforts: tiers },
    { slug: "exowatt/sol", label: "Sol", vendor: "openai", efforts: { ...tiers, max: "xhigh" } },
    { slug: "exowatt/kimi", label: "Kimi", vendor: null, efforts: null },
  ],
};

function Picker(props: { simple: boolean }) {
  const [selection, setSelection] = useState({ model: "exowatt/opus", level: "high" });
  const simple: PhiSimplePicker = {
    picker,
    allowedDrivers: [ProviderDriverKind.make("phi"), ProviderDriverKind.make("claudeAgent")],
    thinkingLevel: selection.level,
    onSelect: (_instanceId, model, level) =>
      setSelection((current) => ({ model, level: level ?? current.level })),
  };
  return (
    <>
      <output aria-label="Selection">{`${selection.model}@${selection.level}`}</output>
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

/** Tier headings top to bottom, as the list lays them out. */
const tierHeadings = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-model-picker-tier]"))
    .toSorted((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
    .map((heading) => heading.textContent);

it("lists Phi by effort tier and picks a model with its tier", async () => {
  await using screen = await render(<Picker simple />);
  const selection = screen.getByRole("status", { name: "Selection" });
  // The trigger names the model and tier; the tier stands in for the effort suffix.
  const trigger = screen.getByRole("button", { name: "Opus · High", exact: true });
  await expect.element(trigger).toBeVisible();
  await expect.element(screen.getByText("effort glyph")).not.toBeInTheDocument();

  await trigger.click();
  await expect.poll(tierHeadings).toEqual(["Low", "Medium", "High", "Max"]);
  for (const name of ["Opus, Low", "Sol, Medium", "Kimi, Max"]) {
    await expect.element(page.getByRole("option", { name })).toBeVisible();
  }
  // The tiers replace Phi's own list, versioned names and its default included.
  await expect.element(page.getByText("Claude Opus 5.5 exowatt")).not.toBeInTheDocument();
  await expect.element(page.getByText("Phi default")).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("option", { name: "Opus, High" }))
    .toHaveAttribute("data-selected");
  await expect
    .element(page.getByRole("option", { name: "Opus, Low" }))
    .not.toHaveAttribute("data-selected");
  // The rail offers only what the policy allows.
  await expect.element(page.getByRole("button", { name: "Claude", exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Codex", exact: true }))
    .not.toBeInTheDocument();

  await page.getByRole("option", { name: "Sol, Max" }).click();
  await expect.element(selection).toHaveTextContent("exowatt/sol@max");
  await expect.element(page.getByPlaceholder("Search models...")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Sol · Max", exact: true }))
    .toBeVisible();

  // Search keeps the tiers and filters by label; a model without effort leaves it as it is.
  await screen.getByRole("button", { name: "Sol · Max", exact: true }).click();
  await userEvent.keyboard("ki");
  await expect.element(page.getByRole("option", { name: "Kimi, Low" })).toBeVisible();
  await expect.element(page.getByRole("option", { name: "Sol, Low" })).not.toBeInTheDocument();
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
    .toHaveTextContent("exowatt/kimi@high");
});
