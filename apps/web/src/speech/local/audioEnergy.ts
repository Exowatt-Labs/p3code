/** Plain energy gate shared by the partial-transcription scheduler and the final-pass tail check (no VAD model). */
export const DEFAULT_SILENCE_RMS = 0.01;

export function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSquares = 0;
  for (const sample of samples) sumSquares += sample * sample;
  return Math.sqrt(sumSquares / samples.length);
}

/** The largest RMS among consecutive `frameLength`-sample frames, instead of one RMS over the whole span: a long-span mean can read as quiet even with one short loud frame inside it. Trailing partial frame included as-is. */
export function maxFrameRms(samples: Float32Array, frameLength: number): number {
  if (samples.length === 0) return 0;
  if (frameLength <= 0) return rms(samples);
  let max = 0;
  for (let start = 0; start < samples.length; start += frameLength) {
    const frameRms = rms(samples.subarray(start, Math.min(start + frameLength, samples.length)));
    if (frameRms > max) max = frameRms;
  }
  return max;
}
