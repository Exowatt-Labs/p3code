// Draws the Clonk theme's art into apps/web/src/assets: two dithered dot fields and a soft haze.
// Seeded, so a rerun writes identical files. Usage: node apps/web/scripts/generate-clonk-art.ts
// One image pixel per 2 CSS pixels: index.css shows the fields at 2x with pixelated rendering.
import * as NodeFS from "node:fs";
import * as NodeZlib from "node:zlib";

const outDir = process.argv[2] ?? new URL("../src/assets", import.meta.url).pathname;
const CW = 240; // cells per band (960 CSS px)
const CH = 400; // cells tall (1600 CSS px)

function makeRand(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}
function makeNoise(rand: () => number) {
  const G = 64;
  const grid = Array.from({ length: G * G }, rand);
  const lattice = (x: number, y: number) =>
    grid[(((y % G) + G) % G) * G + (((x % G) + G) % G)] ?? 0;
  const fade = (t: number) => t * t * (3 - 2 * t);
  const noise = (x: number, y: number) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = fade(x - xi);
    const yf = fade(y - yi);
    const a = lattice(xi, yi);
    const b = lattice(xi + 1, yi);
    const c = lattice(xi, yi + 1);
    const d = lattice(xi + 1, yi + 1);
    return a + (b - a) * xf + (c - a) * yf + (a - b - c + d) * xf * yf;
  };
  return (x: number, y: number) => {
    let sum = 0;
    let amp = 0.5;
    let f = 1;
    for (let o = 0; o < 5; o++) {
      sum += amp * noise(x * f, y * f);
      amp *= 0.5;
      f *= 2.03;
    }
    return sum / 0.97;
  };
}
const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};
const bayer = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
].map((row) => row.map((v) => (v + 0.5) / 16));

/** Two passes of a separable box blur on a CW x CH grid, about a gaussian. */
function blur(src: Float32Array, radius: number): Float32Array {
  let a = src;
  for (let pass = 0; pass < 2; pass++) {
    for (const horizontal of [true, false]) {
      const out = new Float32Array(a.length);
      const [len, lines] = horizontal ? [CW, CH] : [CH, CW];
      for (let line = 0; line < lines; line++) {
        const at = (k: number) => (horizontal ? line * CW + k : k * CW + line);
        let sum = 0;
        for (let k = -radius; k <= radius; k++)
          sum += a[at(Math.min(len - 1, Math.max(0, k)))] ?? 0;
        for (let k = 0; k < len; k++) {
          out[at(k)] = sum / (2 * radius + 1);
          sum +=
            (a[at(Math.min(len - 1, k + radius + 1))] ?? 0) - (a[at(Math.max(0, k - radius))] ?? 0);
        }
      }
      a = out;
    }
  }
  return a;
}

/** CSS px of the band that lie inside the chat lane; index.css anchors the band's inner edge there. */
const LANE_OVERLAP = 96;

function band(side: "left" | "right", seed: number) {
  const rand = makeRand(seed);
  const fbm = makeNoise(rand);
  const fields = new Float32Array(CW * CH);
  for (let cy = 0; cy < CH; cy++) {
    for (let cx = 0; cx < CW; cx++) {
      // 0 at the window edge, 1 at the inner edge of the band.
      const inward = side === "left" ? cx / CW : 1 - cx / CW;
      // CSS px outside the chat lane's edge (negative inside it).
      const outside = (1 - inward) * CW * 4 - LANE_OVERLAP;
      const v = cy / CH;
      const s = 1 / 30;
      const wx = fbm(cx * s * 0.55 + 11.3, cy * s * 0.55 + 4.1);
      const wy = fbm(cx * s * 0.55 + 2.7, cy * s * 0.55 + 19.8);
      const n = fbm(cx * s + wx * 2.8, cy * s * 1.2 + wy * 2.8);
      // Full a couple of hundred px out from the lane, thinning to nothing at its edge along a
      // line that wanders a few hundred px down the band, so the field ends in clouds, not a rail.
      const drift = fbm(cy * s * 0.35 + 40.2, 3.3 + (side === "left" ? 0 : 17));
      const reach = smooth(-30, 150, outside + (drift - 0.5) * 220 + (wx - 0.5) * 240);
      // Large dark gaps between the clouds, so a narrow band never reads as one long rail.
      const clump = smooth(0.34, 0.6, fbm(cx * s * 0.3 + 71.7, cy * s * 0.3 + 5.9));
      // The right band carries a heavier plume through its lower half.
      const plume = side === "right" ? 0.25 * smooth(0.45, 0.9, v) : 0;
      // Fade in from the top so the field never starts at a hard line under the header.
      const top = smooth(0, 0.12, v);
      fields[cy * CW + cx] =
        Math.min(1, Math.max(0, (n - 0.4) * 3)) *
        Math.min(1, reach + plume * (1 - inward)) *
        clump *
        top;
    }
  }
  // A faint gray glow under the dots, so the field reads as a soft cloud rather than speckle.
  const glow = blur(fields, 6);
  const W = CW * 2;
  const H = CH * 2;
  const px = new Uint8Array(W * H * 2);
  for (let cy = 0; cy < CH; cy++) {
    for (let cx = 0; cx < CW; cx++) {
      const field = fields[cy * CW + cx] ?? 0;
      const haze = Math.round((glow[cy * CW + cx] ?? 0) * 0.12 * 255);
      for (const [dx, dy] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ]) {
        const i = ((cy * 2 + dy) * W + cx * 2 + dx) * 2;
        px[i] = 255;
        px[i + 1] = haze;
      }
      // Jittered Bayer threshold: ordered halftone without straight runs in sparse areas.
      if (field <= (bayer[cy % 4]?.[cx % 4] ?? 0) * 0.8 + rand() * 0.15) continue;
      const level = Math.min(1, 0.22 + field ** 0.8 * 0.58 + (rand() - 0.5) * 0.2);
      px[(cy * 2 * W + cx * 2) * 2 + 1] = Math.round(
        Math.max(0.14, Math.round(level * 6) / 6) * 255,
      );
    }
  }
  return encode(W, H, px);
}

function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(NodeZlib.crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}
function encode(W: number, H: number, px: Uint8Array) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 4; // gray + alpha
  const raw = Buffer.alloc((W * 2 + 1) * H);
  for (let y = 0; y < H; y++) {
    Buffer.from(px.buffer, y * W * 2, W * 2).copy(raw, y * (W * 2 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", NodeZlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

for (const [side, seed] of [
  ["left", 11],
  ["right", 23],
] as const) {
  const png = band(side, seed);
  const file = `${outDir}/clonk-field-${side}.png`;
  NodeFS.writeFileSync(file, png);
  console.log(file, png.length, "bytes");
}

// A soft smoke cloud for the middle of the chat: low-res fbm, upscaled smoothly by the browser.
// Koi's is a third as strong: over its empty center the full one read as a heavy blur.
for (const [name, strength] of [
  ["clonk-haze", 0.09],
  ["koi-haze", 0.03],
] as const) {
  const W = 160;
  const H = 120;
  const rand = makeRand(91);
  const fbm = makeNoise(rand);
  const px = new Uint8Array(W * H * 2);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = x / (W - 1) - 0.5;
      const v = y / (H - 1) - 0.5;
      // Elliptical falloff so the cloud never meets the image edge.
      const r = Math.hypot(u / 0.5, v / 0.5);
      const mask = 1 - smooth(0.35, 1, r);
      const n = fbm(x / 22 + 3.1, y / 18 + 7.7);
      const a = mask * (0.55 + 0.45 * smooth(0.25, 0.8, n));
      const i = (y * W + x) * 2;
      px[i] = 255;
      px[i + 1] = Math.round(a * strength * 255);
    }
  }
  const png = encode(W, H, px);
  NodeFS.writeFileSync(`${outDir}/${name}.png`, png);
  console.log(`${outDir}/${name}.png`, png.length, "bytes");
}
