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

export type DecodedPcmWav = {
  readonly sampleRate: number;
  readonly samples: Float32Array;
};

/** The inverse of {@link encodeMonoPcmWav}: mono, 16-bit PCM WAV only (what this client ever produces). */
export function decodeMonoPcmWav(wav: Uint8Array): DecodedPcmWav {
  if (wav.length < 44) throw new Error("Not a valid WAV file (too short).");
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const readAscii = (offset: number, length: number) =>
    new TextDecoder().decode(wav.subarray(offset, offset + length));
  if (readAscii(0, 4) !== "RIFF" || readAscii(8, 4) !== "WAVE") {
    throw new Error("Not a valid WAV file (missing RIFF/WAVE header).");
  }

  let offset = 12;
  let format: { channels: number; sampleRate: number; bitsPerSample: number } | null = null;
  let dataOffset = -1;
  let dataLength = 0;
  while (offset + 8 <= wav.length) {
    const chunkId = readAscii(offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    const chunkStart = offset + 8;
    if (chunkId === "fmt ") {
      format = {
        channels: view.getUint16(chunkStart + 2, true),
        sampleRate: view.getUint32(chunkStart + 4, true),
        bitsPerSample: view.getUint16(chunkStart + 14, true),
      };
    } else if (chunkId === "data") {
      dataOffset = chunkStart;
      dataLength = chunkSize;
    }
    // Chunks are word-aligned; an odd size has one byte of padding after it.
    offset = chunkStart + chunkSize + (chunkSize % 2);
  }

  if (!format) throw new Error("Not a valid WAV file (missing fmt chunk).");
  if (dataOffset < 0) throw new Error("Not a valid WAV file (missing data chunk).");
  if (format.channels !== 1) throw new Error("Only mono WAV audio is supported.");
  if (format.bitsPerSample !== 16) throw new Error("Only 16-bit PCM WAV audio is supported.");

  const sampleCount = Math.floor(Math.min(dataLength, wav.length - dataOffset) / 2);
  const samples = new Float32Array(sampleCount);
  for (let index = 0; index < sampleCount; index++) {
    const int16 = view.getInt16(dataOffset + index * 2, true);
    samples[index] = int16 < 0 ? int16 / 0x8000 : int16 / 0x7fff;
  }
  return { sampleRate: format.sampleRate, samples };
}
