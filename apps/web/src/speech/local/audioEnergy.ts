/** Plain energy gate shared by the partial-transcription scheduler and the final-pass tail check (no VAD model). */
export const DEFAULT_SILENCE_RMS = 0.01;

export function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSquares = 0;
  for (const sample of samples) sumSquares += sample * sample;
  return Math.sqrt(sumSquares / samples.length);
}
