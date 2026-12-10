/**
 * exowatt: the organization's simple Phi model picker (`limits.providers.phiModelPicker`). The
 * Phi panel lists the organization's effort tiers, each with the short-named models it puts
 * there; a row is a model and a Phi thinking level together. Without it in the policy none of
 * this runs.
 */
import { getDescriptorStringValue } from "@t3tools/client-runtime/model-traits";
import {
  type ManagedPhiModelPicker,
  type ModelFavorite,
  managedPhiModelPickerTiers,
  type ManagedPolicySummary,
  type ProviderDriverKind,
  type ProviderInstanceId,
} from "@t3tools/contracts";

import { providerModelKey } from "../../modelOrdering";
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
  if (!picker || !managedPhiModelPickerTiers(picker).some((tier) => tier.models.length > 0)) {
    return null;
  }
  return { picker, allowedDrivers: providers?.allowedDrivers ?? [] };
}

/**
 * The organization's featured Phi models (`limits.providers.phiFeaturedModels`) on each Phi
 * instance, as favorites: the picker shows them with the person's own and never saves them.
 */
export function phiFeaturedFavorites(
  policy: ManagedPolicySummary | undefined,
  instanceEntries: ReadonlyArray<{
    readonly instanceId: ProviderInstanceId;
    readonly driverKind: ProviderDriverKind;
  }>,
  personalFavorites: ReadonlyArray<Pick<ModelFavorite, "provider" | "model" | "options">> = [],
): Array<{ readonly provider: ProviderInstanceId; readonly model: string }> {
  const featured = policy?.limits?.providers?.phiFeaturedModels ?? [];
  const personalFavoriteKeys = new Set(
    personalFavorites
      .filter((favorite) => !favorite.options?.length)
      .map((favorite) => providerModelKey(favorite.provider, favorite.model)),
  );
  return instanceEntries
    .filter((entry) => entry.driverKind === "phi")
    .flatMap((entry) => featured.map((model) => ({ provider: entry.instanceId, model })))
    .filter(
      (favorite) => !personalFavoriteKeys.has(providerModelKey(favorite.provider, favorite.model)),
    );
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
 * The rows for one Phi instance: the organization's tiers in its order, each with its own models
 * that Phi offers, in the tier's order. A search keeps the models whose label matches, under
 * their tiers.
 */
export function phiTierRows(input: {
  readonly picker: ManagedPhiModelPicker;
  readonly instanceId: ProviderInstanceId;
  readonly offered: ReadonlySet<string>;
  readonly query: string;
}): PhiTierRow[] {
  const query = input.query.trim().toLowerCase();
  const bySlug = new Map(input.picker.models.map((model) => [model.slug, model] as const));
  return managedPhiModelPickerTiers(input.picker).flatMap(({ effort: tier, models: slugs }) =>
    slugs
      .flatMap((slug) => {
        const model = bySlug.get(slug);
        return model && input.offered.has(slug) && model.label.toLowerCase().includes(query)
          ? [model]
          : [];
      })
      .map((model, index) => ({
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

/**
 * The trigger's text for a picker model: `Opus · High` at whatever level it runs at, a tier's or
 * one the effort column picked, or the label alone when Phi offers it none.
 */
export function phiSimpleTriggerLabel(
  picker: ManagedPhiModelPicker,
  model: string,
  thinkingLevel: string | null,
): { readonly model: PhiPickerModel; readonly label: string } | null {
  const pickerModel = picker.models.find((candidate) => candidate.slug === model);
  if (!pickerModel) return null;
  return {
    model: pickerModel,
    label:
      thinkingLevel === null
        ? pickerModel.label
        : `${pickerModel.label} · ${phiTierLabel(thinkingLevel)}`,
  };
}

/**
 * The Phi thinking level the composer's model runs at, when Phi offers levels for it: the one
 * picked, else its default (under the simple picker the server marks Phi's own on every model).
 */
export function phiThinkingLevel(
  traits: Pick<
    TraitsSelectionInput,
    | "provider"
    | "instanceId"
    | "models"
    | "model"
    | "modelOptions"
    | "reportedModelSelection"
    | "includePlanAgent"
  > | null,
): string | null {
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
