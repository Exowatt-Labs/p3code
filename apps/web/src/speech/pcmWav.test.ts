import { expect, it } from "vite-plus/test";
import { encodeMonoPcmWav } from "./pcmWav";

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
