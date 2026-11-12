// Exowatt: live preview for Phonon-2, which has no native streaming. Each preview re-decodes
// only the tail of the recording since the last commit; once the tail grows past
// PREVIEW_TAIL_MAX it commits the older part, cut at its quietest moment, so a long dictation
// keeps updating at a bounded cost. The final transcript still decodes the whole recording.

export const PHONON_SAMPLE_RATE = 16_000;
/** How often the preview re-decodes the tail. */
export const PREVIEW_STEP_SAMPLES = 1.5 * PHONON_SAMPLE_RATE;
/** The longest tail a preview decodes before part of it is committed. */
const PREVIEW_TAIL_MAX_SAMPLES = 20 * PHONON_SAMPLE_RATE;
/** A commit leaves at least this much recent audio in the tail, where words are still arriving. */
const PREVIEW_TAIL_KEEP_SAMPLES = 4 * PHONON_SAMPLE_RATE;
/** A commit takes at least this much audio, so commits stay rare. */
const PREVIEW_COMMIT_MIN_SAMPLES = 8 * PHONON_SAMPLE_RATE;
const QUIET_FRAME_SAMPLES = 0.1 * PHONON_SAMPLE_RATE;

/**
 * Where to commit the preview's tail `[committedAt, end)`, or undefined while it is short
 * enough to decode whole. The cut is the start of the quietest 100 ms frame in the range a
 * commit may take, so it rarely lands inside a word.
 */
export function phononPreviewCommitPoint(
  pcm: Float32Array,
  committedAt: number,
  end: number,
): number | undefined {
  if (end - committedAt <= PREVIEW_TAIL_MAX_SAMPLES) return undefined;
  const from = committedAt + PREVIEW_COMMIT_MIN_SAMPLES;
  const to = end - PREVIEW_TAIL_KEEP_SAMPLES - QUIET_FRAME_SAMPLES;
  let best = to;
  let bestEnergy = Number.POSITIVE_INFINITY;
  for (let start = from; start <= to; start += QUIET_FRAME_SAMPLES) {
    let energy = 0;
    for (let index = start; index < start + QUIET_FRAME_SAMPLES; index += 1) {
      const sample = pcm[index] ?? 0;
      energy += sample * sample;
    }
    if (energy < bestEnergy) {
      bestEnergy = energy;
      best = start;
    }
  }
  return best;
}

/** Joins committed preview text and the next decoded piece with one space. */
export function joinPreviewText(left: string, right: string): string {
  if (!left) return right;
  if (!right) return left;
  return `${left} ${right}`;
}
