/**
 * exowatt: the organization's simple Phi model picker (`limits.providers.phiModelPicker`). The
 * Phi panel lists effort tiers, each with the same short-named models; a row is a model and a Phi
 * thinking level together. Without it in the policy none of this runs.
 */
import { getDescriptorStringValue } from "@t3tools/client-runtime/model-traits";
import type {
  ManagedPhiModelPicker,
  ManagedPolicySummary,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";

import { modelPickerTierKey } from "./modelPickerKeys";
import { getTraitsSectionVisibility, type TraitsSelectionInput } from "./TraitsPicker";

export type PhiPickerModel = ManagedPhiModelPicker["models"][number];

/** What the model picker needs to show the simple Phi list and apply a pick. */
export interface PhiSimplePicker {
  readonly picker: ManagedPhiModelPicker;
  /** The drivers the policy allows; the provider rail shows only these. */
  readonly allowedDrivers: ReadonlyArray<ProviderDriverKind>;
  /** The Phi thinking level the current selection runs at, or null when Phi offers none. */
  readonly thinkingLevel: string | null;
  /** Picks a Phi model; `thinkingLevel` is null for a model that takes no effort. */
  readonly onSelect: (
    instanceId: ProviderInstanceId,
    model: string,
    thinkingLevel: string | null,
  ) => void;
}

/** The option id Phi's effort control writes (see provider-pi `thinkingCapabilities.ts`). */
export const PHI_THINKING_OPTION_ID = "thinkingLevel";

const TIER_LABELS: Readonly<Record<string, string>> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

export const phiTierLabel = (tier: string) => TIER_LABELS[tier] ?? tier;

export function phiModelPickerFromPolicy(
  policy: ManagedPolicySummary | undefined,
): { picker: ManagedPhiModelPicker; allowedDrivers: ReadonlyArray<ProviderDriverKind> } | null {
  const providers = policy?.limits?.providers;
  const picker = providers?.phiModelPicker;
  if (!picker || picker.models.length === 0 || picker.efforts.length === 0) return null;
  return { picker, allowedDrivers: providers?.allowedDrivers ?? [] };
}

/** The tier a pick under `tier` applies, or null when the model takes no effort there. */
export const phiPickerTierLevel = (model: PhiPickerModel, tier: string) =>
  model.efforts?.[tier] === undefined ? null : tier;

export interface PhiTierRow {
  readonly key: string;
  readonly instanceId: ProviderInstanceId;
  readonly tier: string;
  /** The tier's heading when this row opens it. */
  readonly heading: string | null;
  readonly model: PhiPickerModel;
}

/**
 * The rows for one Phi instance: every tier with the picker's models Phi offers, in the
 * organization's order. A search keeps the models whose label matches, under their tiers.
 */
export function phiTierRows(input: {
  readonly picker: ManagedPhiModelPicker;
  readonly instanceId: ProviderInstanceId;
  readonly offered: ReadonlySet<string>;
  readonly query: string;
}): PhiTierRow[] {
  const query = input.query.trim().toLowerCase();
  const models = input.picker.models.filter(
    (model) => input.offered.has(model.slug) && model.label.toLowerCase().includes(query),
  );
  return input.picker.efforts.flatMap((tier) =>
    models.map((model, index) => ({
      key: modelPickerTierKey(input.instanceId, tier, model.slug),
      instanceId: input.instanceId,
      tier,
      heading: index === 0 ? phiTierLabel(tier) : null,
      model,
    })),
  );
}

/** Whether a row is the current selection: its model, at its tier when it takes one there. */
export function isPhiTierRowSelected(
  row: Pick<PhiTierRow, "tier" | "model">,
  model: string,
  thinkingLevel: string | null,
): boolean {
  if (row.model.slug !== model) return false;
  return phiPickerTierLevel(row.model, row.tier) === null || thinkingLevel === row.tier;
}

/** The trigger's text for a picker model: `Opus · High`, or the label alone off the tiers. */
export function phiSimpleTriggerLabel(
  picker: ManagedPhiModelPicker,
  model: string,
  thinkingLevel: string | null,
): { readonly model: PhiPickerModel; readonly label: string } | null {
  const pickerModel = picker.models.find((candidate) => candidate.slug === model);
  if (!pickerModel) return null;
  const tier =
    thinkingLevel !== null &&
    picker.efforts.includes(thinkingLevel) &&
    phiPickerTierLevel(pickerModel, thinkingLevel) !== null
      ? thinkingLevel
      : null;
  return {
    model: pickerModel,
    label: tier ? `${pickerModel.label} · ${phiTierLabel(tier)}` : pickerModel.label,
  };
}

/** The Phi thinking level the composer's model runs at, when Phi offers levels for it. */
export function phiThinkingLevel(traits: TraitsSelectionInput | null): string | null {
  if (!traits?.instanceId || !traits.model) return null;
  const descriptor = getTraitsSectionVisibility(traits).selectDescriptors.find(
    (candidate) => candidate.id === PHI_THINKING_OPTION_ID,
  );
  return descriptor
    ? getDescriptorStringValue(
        descriptor,
        { instanceId: traits.instanceId, model: traits.model, options: traits.modelOptions ?? [] },
        traits.reportedModelSelection,
      )
    : null;
}
