/**
 * Exowatt: the context-aware compaction defaults P3 hands to the Phi engine.
 *
 * Phi's context-aware compaction ladder (background summary applied at a
 * `checkpoint()` call or at run end instead of mid-run, a hidden budget line,
 * per-model soft ceilings) is off for embedders unless they opt in. Over RPC
 * P3 sessions therefore fell back to legacy compaction: an eager mid-run apply
 * at about 0.8 x (300k - 16k) = 227k tokens, even on 1M-context models.
 *
 * P3 defaults `PI_CONTEXT_BUDGET=on` and raises the default soft ceiling to 500k
 * with `PI_COMPACTION_SOFT_CEILING_TOKENS`. (#232 briefly defaulted the ladder
 * off over a suspected `set_model` cost; on Phi 0.83.0-exo.60 setup RPCs take the
 * same few milliseconds with it on or off.) Both are defaults only:
 * - a value the user already set (shell or provider instance environment) wins,
 *   so `PI_CONTEXT_BUDGET=off` opts out;
 * - Phi itself still prefers a model's `compaction.softCeilingTokens` in
 *   models.json, then `compaction.softCeilingTokens` in settings.json, over the
 *   environment default.
 *
 * Phi builds that predate these variables ignore them and keep legacy behavior.
 *
 * @module PhiCompactionEnvironment
 */

/** Phi's switch for the context-aware compaction ladder. */
export const PI_CONTEXT_BUDGET_ENV = "PI_CONTEXT_BUDGET";
/** P3's default for the ladder: on (a user value still wins). */
export const P3_PHI_CONTEXT_BUDGET_DEFAULT = "on";
/** Phi's host default for `compaction.softCeilingTokens`. */
export const PI_COMPACTION_SOFT_CEILING_ENV = "PI_COMPACTION_SOFT_CEILING_TOKENS";
/** P3's default soft ceiling: half of a 1M window, where Opus and Fable stay sharp. */
export const P3_PHI_SOFT_CEILING_TOKENS = 500_000;

const isSet = (value: string | undefined): boolean => (value?.trim() ?? "") !== "";

/** Builds the compaction overlay for a Phi spawn; never overrides a value the user set. */
export function phiCompactionEnvironment(input: {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
}): NodeJS.ProcessEnv {
  const { environment } = input;
  const overlay: NodeJS.ProcessEnv = {};
  if (!isSet(environment[PI_CONTEXT_BUDGET_ENV])) {
    overlay[PI_CONTEXT_BUDGET_ENV] = P3_PHI_CONTEXT_BUDGET_DEFAULT;
  }
  if (!isSet(environment[PI_COMPACTION_SOFT_CEILING_ENV])) {
    overlay[PI_COMPACTION_SOFT_CEILING_ENV] = String(P3_PHI_SOFT_CEILING_TOKENS);
  }
  return overlay;
}
