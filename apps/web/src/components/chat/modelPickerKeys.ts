import type { ProviderInstanceId, ProviderOptionSelection } from "@t3tools/contracts";

const MODEL_KEY_PREFIX = "model:";
const LEGACY_SECTION_KEY_PREFIX = "legacy-models:";
const SUB_PROVIDER_SECTION_KEY_PREFIX = "sub-provider:";

export function modelPickerModelKey(instanceId: ProviderInstanceId, slug: string): string {
  return `${MODEL_KEY_PREFIX}${instanceId.length}:${instanceId}${slug}`;
}

export function parseModelPickerModelKey(
  key: string,
): { instanceId: ProviderInstanceId; slug: string } | null {
  if (!key.startsWith(MODEL_KEY_PREFIX)) {
    return null;
  }
  const encoded = key.slice(MODEL_KEY_PREFIX.length);
  const separatorIndex = encoded.indexOf(":");
  if (separatorIndex === -1) {
    return null;
  }

  const instanceIdLengthText = encoded.slice(0, separatorIndex);
  if (!/^\d+$/.test(instanceIdLengthText)) {
    return null;
  }

  const instanceIdLength = Number(instanceIdLengthText);
  const value = encoded.slice(separatorIndex + 1);
  if (!Number.isSafeInteger(instanceIdLength) || instanceIdLength > value.length) {
    return null;
  }

  return {
    instanceId: value.slice(0, instanceIdLength) as ProviderInstanceId,
    slug: value.slice(instanceIdLength),
  };
}

export function modelPickerLegacySectionKey(instanceId: ProviderInstanceId): string {
  return `${LEGACY_SECTION_KEY_PREFIX}${instanceId}`;
}

export function parseModelPickerLegacySectionKey(key: string): ProviderInstanceId | null {
  return key.startsWith(LEGACY_SECTION_KEY_PREFIX)
    ? (key.slice(LEGACY_SECTION_KEY_PREFIX.length) as ProviderInstanceId)
    : null;
}

const TIER_KEY_PREFIX = "tier:";

/** exowatt: one row of the simple Phi picker, a model under an effort tier. */
export function modelPickerTierKey(
  instanceId: ProviderInstanceId,
  tier: string,
  slug: string,
): string {
  return `${TIER_KEY_PREFIX}${modelPickerModelKey(instanceId, `${tier.length}:${tier}${slug}`)}`;
}

export function parseModelPickerTierKey(
  key: string,
): { instanceId: ProviderInstanceId; tier: string; slug: string } | null {
  if (!key.startsWith(TIER_KEY_PREFIX)) return null;
  const model = parseModelPickerModelKey(key.slice(TIER_KEY_PREFIX.length));
  if (!model) return null;
  const separatorIndex = model.slug.indexOf(":");
  const tierLengthText = model.slug.slice(0, separatorIndex);
  if (separatorIndex === -1 || !/^\d+$/.test(tierLengthText)) return null;
  const rest = model.slug.slice(separatorIndex + 1);
  const tierLength = Number(tierLengthText);
  if (tierLength > rest.length) return null;
  return {
    instanceId: model.instanceId,
    tier: rest.slice(0, tierLength),
    slug: rest.slice(tierLength),
  };
}

const COMBO_KEY_PREFIX = "combo:";

/** exowatt: personal-default. A saved model and effort combo in Favorites. */
export function modelPickerComboKey(
  instanceId: ProviderInstanceId,
  slug: string,
  options: ReadonlyArray<ProviderOptionSelection>,
): string {
  return `${COMBO_KEY_PREFIX}${JSON.stringify([instanceId, slug, options])}`;
}

export function parseModelPickerComboKey(key: string): {
  instanceId: ProviderInstanceId;
  slug: string;
  options: ReadonlyArray<ProviderOptionSelection>;
} | null {
  if (!key.startsWith(COMBO_KEY_PREFIX)) return null;
  try {
    const [instanceId, slug, options] = JSON.parse(key.slice(COMBO_KEY_PREFIX.length)) as [
      ProviderInstanceId,
      string,
      ReadonlyArray<ProviderOptionSelection>,
    ];
    return typeof instanceId === "string" && typeof slug === "string" && Array.isArray(options)
      ? { instanceId, slug, options }
      : null;
  } catch {
    return null;
  }
}

export function modelPickerSubProviderSectionKey(
  instanceId: ProviderInstanceId,
  subProvider: string,
): string {
  return `${SUB_PROVIDER_SECTION_KEY_PREFIX}${instanceId.length}:${instanceId}${subProvider}`;
}
