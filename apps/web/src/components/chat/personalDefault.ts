/**
 * exowatt: personal-default. Saved model and effort combos, and the default model a person sets
 * for new threads on this machine, which outlives the organization's managed default.
 */
import {
  isReasoningControl,
  selectableProviderOptionChoices,
} from "@t3tools/client-runtime/model-traits";
import type {
  EnvironmentId,
  ModelSelection,
  ProviderInstanceId,
  ProviderOptionDescriptor,
  ProviderOptionSelection,
  ServerProviderModel,
  ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts";
import { modelFavoriteOptionsKey } from "@t3tools/contracts/settings";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";

import { useUpdateEnvironmentModelPreferences } from "~/hooks/useSettings";
import { orgSignInEnvironment } from "../../state/orgSignIn";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

export interface ModelCombo {
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly options?: ReadonlyArray<ProviderOptionSelection> | undefined;
}

/** Two combos name the same model and effort; a missing effort reads as the model's default. */
export function isSameCombo(
  a: ModelCombo,
  b: ModelCombo,
  descriptor?: ProviderOptionDescriptor | null,
): boolean {
  if (a.instanceId !== b.instanceId || a.model !== b.model) return false;
  if (!descriptor) return modelFavoriteOptionsKey(a.options) === modelFavoriteOptionsKey(b.options);
  return effortValue(a.options, descriptor) === effortValue(b.options, descriptor);
}

/** The level a combo runs at for this reasoning control: its own, else the control's default. */
export function effortValue(
  options: ReadonlyArray<ProviderOptionSelection> | undefined,
  descriptor: ProviderOptionDescriptor,
): string | boolean | undefined {
  const own = options?.find((option) => option.id === descriptor.id)?.value;
  if (own !== undefined) return own;
  return descriptor.type === "select"
    ? selectableProviderOptionChoices(descriptor).find((choice) => choice.isDefault)?.id
    : false;
}

/** The reasoning control among a model's options, the one a combo saves. */
export function reasoningDescriptor(
  models: ReadonlyArray<ServerProviderModel>,
  slug: string,
): ProviderOptionDescriptor | null {
  const descriptors = models.find((model) => model.slug === slug)?.capabilities?.optionDescriptors;
  return descriptors?.find(isReasoningControl) ?? null;
}

/** How a combo's effort reads, such as `High`; null for a model alone. */
export function comboEffortLabel(
  models: ReadonlyArray<ServerProviderModel>,
  slug: string,
  options: ReadonlyArray<ProviderOptionSelection> | undefined,
): string | null {
  const option = options?.[0];
  if (!option) return null;
  const descriptor = models
    .find((model) => model.slug === slug)
    ?.capabilities?.optionDescriptors?.find((candidate) => candidate.id === option.id);
  if (descriptor?.type === "select") {
    const choice = selectableProviderOptionChoices(descriptor).find(
      (candidate) => candidate.id === option.value,
    );
    if (choice) return choice.label;
  }
  if (descriptor?.type === "boolean") {
    return `${descriptor.label} ${option.value === true ? "On" : "Off"}`;
  }
  const text = String(option.value);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const noSettingsAtom = Atom.make<ServerSettings | null>(null);

/** The organization's default for new threads while signed in to a P3 Cloud, else null. */
export function useOrgDefaultModel(environmentId: EnvironmentId | null): ModelSelection | null {
  const query = useEnvironmentQuery(
    environmentId === null ? null : orgSignInEnvironment.status({ environmentId, input: {} }),
  );
  return query.data?.defaultModel ?? null;
}

/**
 * The default model for new threads on this machine and the actions on it. `personal` is a
 * default the person set; without a P3 Cloud a default from before P3 recorded it counts too.
 */
export function useDefaultModel(environmentId: EnvironmentId | null) {
  const settings = useAtomValue(
    environmentId ? serverEnvironment.settingsValueAtom(environmentId) : noSettingsAtom,
  );
  const orgDefault = useOrgDefaultModel(environmentId);
  const save = useAtomCommand(serverEnvironment.updateSettings, "default model update");
  const selection = settings?.defaultModelSelection ?? null;
  const source = settings?.defaultModelSelectionSource ?? null;
  const update = (patch: ServerSettingsPatch) => {
    if (environmentId) void save({ environmentId, input: { patch } });
  };
  return {
    selection,
    orgDefault,
    personal: selection !== null && (source === "person" || (source === null && !orgDefault)),
    setDefault: (combo: ModelCombo) =>
      update({
        defaultModelSelection: {
          instanceId: combo.instanceId,
          model: combo.model,
          ...(combo.options && combo.options.length > 0 ? { options: [...combo.options] } : {}),
        },
        defaultModelSelectionSource: "person",
      }),
    /** Back to the organization's default when signed in, else no default. */
    clearDefault: () =>
      update(
        orgDefault
          ? { defaultModelSelection: orgDefault, defaultModelSelectionSource: "organization" }
          : { defaultModelSelection: null, defaultModelSelectionSource: null },
      ),
  };
}

/** Adds or removes one saved combo. */
export function useToggleFavoriteCombo(environmentId: EnvironmentId | null) {
  const save = useUpdateEnvironmentModelPreferences(environmentId);
  return (combo: ModelCombo, favorite: boolean) =>
    void save({
      setModelFavorites: [
        {
          provider: combo.instanceId,
          model: combo.model,
          ...(combo.options && combo.options.length > 0 ? { options: [...combo.options] } : {}),
          favorite,
        },
      ],
    });
}
