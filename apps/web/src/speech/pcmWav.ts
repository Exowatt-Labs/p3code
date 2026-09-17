/** Encode mono float PCM as a standards-compliant little-endian PCM WAV. */
export function encodeMonoPcmWav(samples: Iterable<Float32Array>, sampleRate = 16_000): Uint8Array {
  if (!Number.isInteger(sampleRate) || sampleRate <= 0) {
    throw new Error("WAV sample rate must be a positive integer.");
  }

  const chunks = [...samples];
  const sampleCount = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const bytes = new Uint8Array(44 + sampleCount * 2);
  const view = new DataView(bytes.buffer);
  const writeAscii = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index++)
      view.setUint8(offset + index, value.charCodeAt(index));
  };
  const writeU32 = (offset: number, value: number) => view.setUint32(offset, value, true);
  const writeU16 = (offset: number, value: number) => view.setUint16(offset, value, true);

  writeAscii(0, "RIFF");
  writeU32(4, bytes.length - 8);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  writeU32(16, 16);
  writeU16(20, 1); // PCM
  writeU16(22, 1); // mono
  writeU32(24, sampleRate);
  writeU32(28, sampleRate * 2); // byte rate
  writeU16(32, 2); // block alignment
  writeU16(34, 16); // bits per sample
  writeAscii(36, "data");
  writeU32(40, sampleCount * 2);

  let offset = 44;
  for (const chunk of chunks) {
    for (const sample of chunk) {
      const clamped = Math.max(-1, Math.min(1, Number.isFinite(sample) ? sample : 0));
      view.setInt16(
        offset,
        clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff),
        true,
      );
      offset += 2;
    }
  }
  return bytes;
}
