import { expect, it } from "vite-plus/test";
import { decodeMonoPcmWav, encodeMonoPcmWav } from "./pcmWav";

it("writes a mono PCM WAV header and signed 16-bit samples", () => {
  const wav = encodeMonoPcmWav([new Float32Array([-1, 0, 1, 2])], 16_000);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe("RIFF");
  expect(new TextDecoder().decode(wav.subarray(8, 12))).toBe("WAVE");
  expect(new TextDecoder().decode(wav.subarray(36, 40))).toBe("data");
  expect(view.getUint32(24, true)).toBe(16_000);
  expect(view.getUint16(22, true)).toBe(1);
  expect(view.getUint16(34, true)).toBe(16);
  expect(view.getUint32(40, true)).toBe(8);
  expect(view.getInt16(44, true)).toBe(-0x8000);
  expect(view.getInt16(46, true)).toBe(0);
  expect(view.getInt16(48, true)).toBe(0x7fff);
  expect(view.getInt16(50, true)).toBe(0x7fff);
});

it("round-trips samples through encode and decode", () => {
  const wav = encodeMonoPcmWav([new Float32Array([-1, -0.5, 0, 0.5, 1])], 16_000);
  const decoded = decodeMonoPcmWav(wav);

  expect(decoded.sampleRate).toBe(16_000);
  expect(decoded.samples.length).toBe(5);
  expect(decoded.samples[0]).toBeCloseTo(-1, 3);
  expect(decoded.samples[2]).toBeCloseTo(0, 3);
  expect(decoded.samples[4]).toBeCloseTo(1, 3);
});

it("decodes multi-chunk WAV files with non-fmt/data chunks in between", () => {
  const base = encodeMonoPcmWav([new Float32Array([0.25, -0.25])], 16_000);
  // Splice in a bogus odd-sized "junk" chunk right after the fmt chunk (offset 36 is "data").
  const junk = new Uint8Array([106, 117, 110, 107, 3, 0, 0, 0, 1, 2, 3, 0]); // "junk", size=3, 3 bytes + pad
  const withJunk = new Uint8Array(base.length + junk.length);
  withJunk.set(base.subarray(0, 36), 0);
  withJunk.set(junk, 36);
  withJunk.set(base.subarray(36), 36 + junk.length);
  const view = new DataView(withJunk.buffer);
  view.setUint32(4, withJunk.length - 8, true); // RIFF size

  const decoded = decodeMonoPcmWav(withJunk);
  expect(decoded.sampleRate).toBe(16_000);
  expect(decoded.samples.length).toBe(2);
});

it("rejects audio that is not mono 16-bit PCM", () => {
  expect(() => decodeMonoPcmWav(new Uint8Array([1, 2, 3]))).toThrow(/too short/);

  const notRiff = encodeMonoPcmWav([new Float32Array([0])], 16_000).slice();
  notRiff.set([0, 0, 0, 0], 0);
  expect(() => decodeMonoPcmWav(notRiff)).toThrow(/RIFF/);
});
