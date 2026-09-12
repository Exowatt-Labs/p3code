import { phiRecordField } from "./PhiRpc.ts";

/** Phi's thinking levels, weakest to strongest. */
export const PHI_THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
export type PhiThinkingLevel = (typeof PHI_THINKING_LEVELS)[number];

/**
 * `xhigh` and `max` are opt-in: a model record that says nothing about them
 * does not support them (Phi docs, "Thinking Level Map"). Everything up to
 * `high` is the provider's default mapping and is assumed supported.
 */
const EXTENDED_LEVELS = new Set<PhiThinkingLevel>(["xhigh", "max"]);

function isThinkingLevel(value: unknown): value is PhiThinkingLevel {
  return (
    typeof value === "string" && (PHI_THINKING_LEVELS as ReadonlyArray<string>).includes(value)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The thinking levels a Phi model record actually supports.
 *
 * Phi is mid-migration here: newer builds advertise a plain `thinkingLevels`
 * array, older ones only carry the tristate `thinkingLevelMap` (string = the
 * value sent to the provider, `null` = unsupported, absent = the provider
 * default for standard levels and unsupported for `xhigh`/`max`). Reading both
 * keeps P3 from offering a level the gateway rejects with `Invalid effort
 * level`. Only when a reasoning model describes neither do we fall back to the
 * full set.
 */
export function phiSupportedThinkingLevels(
  model: Record<string, unknown>,
): ReadonlyArray<PhiThinkingLevel> {
  const advertised = phiRecordField(model, "thinkingLevels");
  if (Array.isArray(advertised)) {
    return advertised.filter(isThinkingLevel);
  }
  const map = phiRecordField(model, "thinkingLevelMap");
  if (isRecord(map)) {
    return PHI_THINKING_LEVELS.filter((level) => {
      const value = map[level];
      if (value === undefined) return !EXTENDED_LEVELS.has(level);
      return value !== null;
    });
  }
  return [...PHI_THINKING_LEVELS];
}

/**
 * The level P3 offers (and sends) when the user has not picked one. `medium`
 * when the model has it, otherwise the nearest supported level — never a level
 * the model does not support, which is the whole point of deriving this.
 */
export function phiDefaultThinkingLevel(
  levels: ReadonlyArray<PhiThinkingLevel>,
): PhiThinkingLevel | undefined {
  if (levels.length === 0) return undefined;
  const supported = new Set(levels);
  const mediumIndex = PHI_THINKING_LEVELS.indexOf("medium");
  for (let distance = 0; distance < PHI_THINKING_LEVELS.length; distance++) {
    // Prefer stepping up from medium before stepping down: a model that only
    // reasons hard (no `medium`) should think, not be silently turned off.
    for (const index of [mediumIndex + distance, mediumIndex - distance]) {
      const level = PHI_THINKING_LEVELS[index];
      if (level && supported.has(level)) return level;
    }
  }
  return undefined;
}
