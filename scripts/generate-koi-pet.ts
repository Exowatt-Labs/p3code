// @effect-diagnostics nodeBuiltinImport:off - A build-time asset script that writes files.
// @effect-diagnostics globalDate:off - Zip entries need a fixed timestamp.
// @effect-diagnostics globalConsole:off - Prints the path it wrote.
// Draws the bundled Koi pet (apps/web/src/components/exowatt-pets/koi.t3pet) in the Koi theme's
// look: a top-down koi made of halftone dots and ASCII glyphs (see koiPondRenderer.ts), one atlas
// per facing. Deterministic, so a rerun writes the same pixels.
// Usage: node scripts/generate-koi-pet.ts [--preview <dir>]
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import JSZip from "jszip";
import sharp from "sharp";

const OUT = new URL("../apps/web/src/components/exowatt-pets/koi.t3pet", import.meta.url).pathname;
const previewIndex = process.argv.indexOf("--preview");
const previewDir = previewIndex === -1 ? null : process.argv[previewIndex + 1];

const CELL_W = 192;
const CELL_H = 208;
const COLS = 8;
const ROWS = 11;
const W = CELL_W * COLS;
const H = CELL_H * ROWS;
/** Source px per character cell; a cell shows one halftone dot or one 5x5 glyph. */
const C = 6;
const GRID_W = Math.floor(CELL_W / C);
const GRID_H = Math.floor(CELL_H / C);
const LEVELS = 11;

// The pond's palette (koiPondRenderer.ts MATERIALS), plus the dark water the fish is cut from.
const RIPPLE = 0;
const WHITE = 1;
const RED = 2;
const ORANGE = 3;
const SUMI = 4;
const FIN = 5;
const MATERIALS: ReadonlyArray<readonly [r: number, g: number, b: number, alpha: number]> = [
  [0xc4, 0xd3, 0xe2, 0.95],
  [0xf3, 0xed, 0xe2, 1],
  [0xe8, 0x58, 0x2f, 1],
  [0xf0, 0x92, 0x45, 1],
  [0x16, 0x19, 0x20, 1],
  [0xdf, 0xe6, 0xee, 0.95],
];
const PLATE: readonly [number, number, number] = [0x0e, 0x14, 0x1d];

// 5x5 glyphs, lightest to heaviest, like the pond's "+ = * # % @".
const GLYPHS = [
  ["..#..", "..#..", "#####", "..#..", "..#.."],
  [".....", "#####", ".....", "#####", "....."],
  ["#.#.#", ".###.", "#####", ".###.", "#.#.#"],
  [".#.#.", "#####", ".#.#.", "#####", ".#.#."],
  ["##..#", "##.#.", "..#..", ".#.##", "#..##"],
  [".###.", "#.#.#", "#.###", "#....", ".####"],
].map((rows) => rows.map((row) => [...row].map((ch) => ch === "#")));

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

function hash(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}
function valueNoise(x: number, y: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const corner = (cx: number, cy: number) => hash(cx * 57 + cy * 131 + seed * 977);
  const a = corner(xi, yi);
  const b = corner(xi + 1, yi);
  const c = corner(xi, yi + 1);
  const d = corner(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function smooth(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Half-width of the body (share of its length) at s, 0 at the snout to 0.78 at the tail root. */
function bodyRadius(s: number): number {
  if (s < 0.2) return 0.162 * Math.sqrt(Math.max(0, 1 - ((0.2 - s) / 0.2) ** 2));
  if (s < 0.3) return 0.162;
  if (s < 0.78) return 0.04 + 0.122 * (0.5 + 0.5 * Math.cos(((s - 0.3) / 0.48) * Math.PI));
  return 0.04;
}
const TAIL_ROOT = 0.76;

/** A Kohaku-Sanke: white with broad red-orange patches and two sumi spots, in (along, across). */
const PATCHES: ReadonlyArray<
  readonly [material: number, s: number, v: number, rs: number, rv: number]
> = [
  [RED, 0.13, 0.08, 0.075, 0.82],
  [ORANGE, 0.37, 0.22, 0.1, 0.78],
  [ORANGE, 0.54, -0.28, 0.07, 0.7],
  [SUMI, 0.29, -0.6, 0.028, 0.3],
  [SUMI, 0.47, 0.62, 0.024, 0.28],
];

interface Pose {
  /** Body centre in cell px and the way the head points (radians, 0 = right, y down). */
  readonly x: number;
  readonly y: number;
  readonly heading: number;
  /** Snout to tail tip in px. */
  readonly length: number;
  /** Constant body curve, radians over the whole body; positive turns the tail clockwise. */
  readonly bend: number;
  /** Tail beat phase (radians) and strength. */
  readonly phase: number;
  readonly sway: number;
  /** Pectoral fin reach (0-1.4) and flap angle (radians, + = spread out). */
  readonly fins: number;
  readonly flap: number;
  /** Body width scale, for a koi rolling on its side. */
  readonly width: number;
  /** Brightness and colour (0 = grey, 1 = full). */
  readonly light: number;
  readonly color: number;
  /** How far the shadow falls below the fish (a leaping koi lifts off it). */
  readonly lift: number;
}

interface Extra {
  /** Ripple rings: centre and radius in px, strength 0-1. */
  readonly rings?: ReadonlyArray<readonly [x: number, y: number, r: number, a: number]>;
  /** Bubbles or droplets: centre, radius, strength. */
  readonly dots?: ReadonlyArray<readonly [x: number, y: number, r: number, a: number]>;
}

const SPINE = 17;

interface Spine {
  readonly xs: Float64Array;
  readonly ys: Float64Array;
}

function layoutSpine(pose: Pose): Spine {
  const xs = new Float64Array(SPINE);
  const ys = new Float64Array(SPINE);
  const step = pose.length / (SPINE - 1);
  // Walk from the snout back; the bend and a wave travelling to the tail turn the direction.
  let angle = pose.heading + Math.PI;
  let x = 0;
  let y = 0;
  for (let i = 0; i < SPINE; i++) {
    xs[i] = x;
    ys[i] = y;
    const s = i / (SPINE - 1);
    const wave = pose.sway * (0.1 + 1.6 * s) * Math.cos(pose.phase - s * 4.6);
    angle += (pose.bend + wave * 4) / SPINE;
    x += Math.cos(angle) * step;
    y += Math.sin(angle) * step;
  }
  // The middle of the body sits on the pose point, so a beating tail never drags the head about.
  const mid = 8;
  const dx = pose.x - xs[mid]!;
  const dy = pose.y - ys[mid]!;
  for (let i = 0; i < SPINE; i++) {
    xs[i] = xs[i]! + dx;
    ys[i] = ys[i]! + dy;
  }
  return { xs, ys };
}

const NONE = 0;
const BODY = 1;
const FINS = 2;

/** What covers point (px, py): region, brightness 0-1 and material. */
function fishAt(
  pose: Pose,
  spine: Spine,
  px: number,
  py: number,
): readonly [number, number, number] {
  const { xs, ys } = spine;
  const L = pose.length;
  let best = Infinity;
  let bestS = 0;
  let bestSide = 0;
  for (let i = 0; i < SPINE - 1; i++) {
    const ax = xs[i]!;
    const ay = ys[i]!;
    const bx = xs[i + 1]! - ax;
    const by = ys[i + 1]! - ay;
    const rx = px - ax;
    const ry = py - ay;
    const u = Math.min(1, Math.max(0, (rx * bx + ry * by) / (bx * bx + by * by || 1)));
    const dx = rx - bx * u;
    const dy = ry - by * u;
    const d = dx * dx + dy * dy;
    if (d < best) {
      best = d;
      bestS = i === SPINE - 2 && u >= 1 ? 2 : i === 0 && u <= 0 ? -1 : (i + u) / (SPINE - 1);
      bestSide = bx * ry - by * rx;
    }
  }
  const dist = Math.sqrt(best) / L;
  const s = bestS;
  const r = bodyRadius(s) * pose.width;
  if (s >= 0 && s <= TAIL_ROOT + 0.02 && dist <= r) {
    const across = dist / r;
    const vn = (bestSide < 0 ? -1 : 1) * across;
    const dorsal = across < 0.14 && s > 0.28 && s < 0.66 ? 0.1 : 0;
    const b = 0.5 + 0.44 * Math.sqrt(1 - across * across) - dorsal;
    let mat = WHITE;
    for (const [patch, ps, pv, rs, rv] of PATCHES) {
      const fray = 0.7 * (valueNoise(s * 18, vn * 3, patch * 7) - 0.5);
      if (((s - ps) / rs) ** 2 + ((vn - pv) / rv) ** 2 < 1 + fray) mat = patch;
    }
    if (s > 0.065 && s < 0.115 && across > 0.48 && across < 0.86) return [BODY, 0, SUMI];
    return [BODY, b, mat];
  }
  if (s > TAIL_ROOT && s <= 1) {
    // Caudal fin: a wide, soft fan with rays and a shallow notch.
    const t = (s - TAIL_ROOT) / (1 - TAIL_ROOT);
    const spread = (0.035 + 0.17 * Math.sin(t * Math.PI * 0.62)) * (0.8 + 0.2 * pose.width);
    if (dist <= spread && !(t > 0.82 && dist < (t - 0.82) * 0.5)) {
      const ray = 0.5 + 0.5 * Math.cos((dist / spread) * Math.PI * 3);
      return [FINS, 0.08 + 0.2 * ray * (1 - 0.3 * t), FIN];
    }
  }
  // Pectoral fins: soft paddles behind the head, angled back and out.
  if (pose.fins > 0) {
    const i = 4;
    const tx = xs[i + 1]! - xs[i - 1]!;
    const ty = ys[i + 1]! - ys[i - 1]!;
    const tl = Math.hypot(tx, ty) || 1;
    for (const side of [-1, 1]) {
      const nx = (-ty / tl) * side;
      const ny = (tx / tl) * side;
      const rootR = bodyRadius(i / (SPINE - 1)) * pose.width * L * 0.8;
      const bxp = xs[i]! + nx * rootR;
      const byp = ys[i]! + ny * rootR;
      const a = 0.55 + pose.flap;
      const dirX = (tx / tl) * Math.cos(a) + nx * Math.sin(a);
      const dirY = (ty / tl) * Math.cos(a) + ny * Math.sin(a);
      const qx = px - bxp;
      const qy = py - byp;
      const u = qx * dirX + qy * dirY;
      const v = -qx * dirY + qy * dirX;
      const len = 0.12 * L * pose.fins;
      const wid = 0.042 * L * Math.min(1.2, pose.fins);
      if (((u - len) / len) ** 2 + (v / wid) ** 2 < 1) {
        const ray = 0.5 + 0.5 * Math.cos((v / wid) * Math.PI * 2);
        return [FINS, 0.1 + 0.2 * ray * (1 - Math.abs(u - len) / len), FIN];
      }
    }
  }
  return [NONE, 0, WHITE];
}

function grey(rgb: readonly [number, number, number], color: number): [number, number, number] {
  const y = 0.3 * rgb[0] + 0.59 * rgb[1] + 0.11 * rgb[2];
  return [0, 1, 2].map((k) => Math.round(y + (rgb[k]! - y) * color)) as [number, number, number];
}

function blend(out: Buffer, at: number, rgb: readonly [number, number, number], alpha: number) {
  const a0 = out[at + 3]! / 255;
  const a = alpha + a0 * (1 - alpha);
  if (a <= 0) return;
  for (let k = 0; k < 3; k++) {
    out[at + k] = Math.round((rgb[k]! * alpha + out[at + k]! * a0 * (1 - alpha)) / a);
  }
  out[at + 3] = Math.round(a * 255);
}

/** Draws one frame into the atlas at (column, row). */
function drawFrame(atlas: Buffer, column: number, row: number, pose: Pose, extra: Extra = {}) {
  const spine = layoutSpine(pose);
  const ox = column * CELL_W;
  const oy = row * CELL_H;
  const px = (x: number, y: number) => ((oy + y) * W + ox + x) * 4;
  // 1. Which pixels the fish covers, and its shadow when it leaps.
  const region = new Uint8Array(CELL_W * CELL_H);
  const tint = new Uint8Array(CELL_W * CELL_H);
  const shadow = new Uint8Array(CELL_W * CELL_H);
  const sdx = pose.lift * 10;
  const sdy = pose.lift * 20;
  for (let y = 0; y < CELL_H; y++) {
    for (let x = 0; x < CELL_W; x++) {
      const [r, , mat] = fishAt(pose, spine, x + 0.5, y + 0.5);
      region[y * CELL_W + x] = r;
      tint[y * CELL_W + x] = mat;
      if (pose.lift > 0)
        shadow[y * CELL_W + x] = fishAt(pose, spine, x + 0.5 - sdx, y + 0.5 - sdy)[0];
    }
  }
  // 2. Under the glyphs, a deep shade of each patch's colour inside a one-pixel dark outline, so
  // the patches read at pet size and the fish stands out on light and dark surfaces alike.
  for (let y = 0; y < CELL_H; y++) {
    for (let x = 0; x < CELL_W; x++) {
      const at = y * CELL_W + x;
      const own = region[at]!;
      if (own !== NONE) {
        const [r, g, b] = grey(
          MATERIALS[tint[at]!]!.slice(0, 3) as [number, number, number],
          pose.color,
        );
        const deep = own === BODY ? 0.42 : 0.3;
        const mix = [r, g, b].map((v, k) => v * (1 - deep) + PLATE[k]! * deep) as unknown as [
          number,
          number,
          number,
        ];
        blend(atlas, px(x, y), mix, own === BODY ? 1 : 0.2);
        continue;
      }
      let near = NONE;
      for (let dy = -1; dy <= 1 && near !== BODY; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= CELL_W || yy >= CELL_H) continue;
          const r = region[yy * CELL_W + xx]!;
          if (r === BODY || (r === FINS && near === NONE)) near = r;
        }
      }
      if (near !== NONE) blend(atlas, px(x, y), PLATE, near === BODY ? 0.95 : 0.55);
      else if (shadow[at] !== NONE) blend(atlas, px(x, y), PLATE, 0.22);
    }
  }
  // 3. One dot or glyph per cell, in the patch colour, clipped to the fish.
  const x0 = Math.floor((CELL_W - GRID_W * C) / 2);
  const y0 = Math.floor((CELL_H - GRID_H * C) / 2);
  const cellBright = new Float32Array(GRID_W * GRID_H);
  const cellMat = new Uint8Array(GRID_W * GRID_H);
  for (let cy = 0; cy < GRID_H; cy++) {
    for (let cx = 0; cx < GRID_W; cx++) {
      let cover = 0;
      for (let y = 0; y < C; y++) {
        for (let x = 0; x < C; x++)
          if (region[(y0 + cy * C + y) * CELL_W + x0 + cx * C + x]) cover++;
      }
      if (cover === 0) continue;
      const [, b, mat] = fishAt(pose, spine, x0 + cx * C + C / 2, y0 + cy * C + C / 2);
      const i = cy * GRID_W + cx;
      cellBright[i] = b * pose.light * (0.55 + 0.45 * (cover / (C * C)));
      cellMat[i] = mat;
    }
  }
  // Rings and bubbles in the open water around the fish.
  const water = (ox2: number, oy2: number, b: number, mat: number) => {
    const cx = Math.floor((ox2 - x0) / C);
    const cy = Math.floor((oy2 - y0) / C);
    if (cx < 0 || cy < 0 || cx >= GRID_W || cy >= GRID_H) return;
    const i = cy * GRID_W + cx;
    if (region[(y0 + cy * C + 3) * CELL_W + x0 + cx * C + 3]) return;
    if (b > cellBright[i]!) {
      cellBright[i] = b;
      cellMat[i] = mat;
    }
  };
  for (const [rx, ry, radius, a] of extra.rings ?? []) {
    for (let cy = 0; cy < GRID_H; cy++) {
      for (let cx = 0; cx < GRID_W; cx++) {
        const cxp = x0 + cx * C + C / 2;
        const cyp = y0 + cy * C + C / 2;
        const d = Math.hypot(cxp - rx, cyp - ry);
        water(cxp, cyp, a * 0.75 * Math.exp(-(((d - radius) / 4) ** 2)), RIPPLE);
      }
    }
  }
  for (const [bx, by, radius, a] of extra.dots ?? []) {
    for (let cy = 0; cy < GRID_H; cy++) {
      for (let cx = 0; cx < GRID_W; cx++) {
        const cxp = x0 + cx * C + C / 2;
        const cyp = y0 + cy * C + C / 2;
        const d = Math.hypot(cxp - bx, cyp - by);
        if (d <= radius) water(cxp, cyp, a * (0.35 + 0.15 * (1 - d / radius)), FIN);
      }
    }
  }
  for (let cy = 0; cy < GRID_H; cy++) {
    for (let cx = 0; cx < GRID_W; cx++) {
      const i = cy * GRID_W + cx;
      const dither = BAYER[(cy & 3) * 4 + (cx & 3)] ?? 0.5;
      const level = Math.min(LEVELS - 1, Math.floor(cellBright[i]! * (LEVELS - 1) + dither));
      if (level <= 0) continue;
      const mat = cellMat[i]!;
      const [r, g, b, alpha] = MATERIALS[mat]!;
      const rgb = mat === RIPPLE ? ([r, g, b] as const) : grey([r, g, b], pose.color);
      const bx = x0 + cx * C;
      const by = y0 + cy * C;
      const inFish = (x: number, y: number) => mat === RIPPLE || region[y * CELL_W + x] !== NONE;
      if (level <= 4) {
        const dot = Math.min(C - 2, 1 + Math.round(level * 0.6));
        const at = Math.floor((C - dot) / 2);
        for (let y = 0; y < dot; y++) {
          for (let x = 0; x < dot; x++) {
            if (inFish(bx + at + x, by + at + y)) {
              blend(atlas, px(bx + at + x, by + at + y), rgb, alpha * (0.55 + 0.11 * level));
            }
          }
        }
        continue;
      }
      const glyph = GLYPHS[level - 5] ?? GLYPHS[5]!;
      for (let y = 0; y < 5; y++) {
        for (let x = 0; x < 5; x++) {
          if (glyph[y]![x] && inFish(bx + x, by + y)) {
            blend(atlas, px(bx + x, by + y), rgb, alpha * (0.85 + 0.03 * (level - 5)));
          }
        }
      }
    }
  }
}

// Animation states: rows and frame counts follow vendor/core/animation.ts.

const CX = CELL_W / 2;
const CY = CELL_H / 2 + 6;
const LENGTH = 156;
const TAU = Math.PI * 2;

const base: Pose = {
  x: CX,
  y: CY,
  heading: 0,
  length: LENGTH,
  bend: 0,
  phase: 0,
  sway: 0.06,
  fins: 1,
  flap: 0,
  width: 1,
  light: 1,
  color: 1,
  lift: 0,
};

/** Facing 1 = head right (the left atlas), -1 = head left. */
type Facing = 1 | -1;
const facePose = (pose: Pose, facing: Facing): Pose =>
  facing === 1
    ? pose
    : { ...pose, x: CELL_W - pose.x, heading: Math.PI - pose.heading, bend: -pose.bend };
const mirror = (items: Extra["rings"]) =>
  (items ?? []).map(([x, y, r, a]) => [CELL_W - x, y, r, a] as const);
const faceExtra = (extra: Extra, facing: Facing): Extra =>
  facing === 1 ? extra : { rings: mirror(extra.rings), dots: mirror(extra.dots) };
const mouth = (pose: Pose): readonly [number, number] => {
  const spine = layoutSpine(pose);
  return [spine.xs[0]!, spine.ys[0]!];
};

type Frames = ReadonlyArray<readonly [Pose, Extra?]>;

/** Hovering in place: a slow tail beat, fins sculling, a gentle drift. */
const idle: Frames = Array.from({ length: 6 }, (_, k) => {
  const p = (TAU * k) / 6;
  return [
    { ...base, phase: p, y: CY + 1.5 * Math.sin(p), flap: 0.12 * Math.sin(p + 1), fins: 0.95 },
  ];
});

/** Swimming: a full tail beat across the row, fins tucked, a wake of bubbles behind. */
const swim = (frames: number, heading = 0): Frames =>
  Array.from({ length: frames }, (_, k) => {
    const p = (TAU * k) / frames;
    const pose = { ...base, heading, phase: p, sway: 0.11, fins: 0.75, flap: -0.25 };
    const tailX = CX - Math.cos(heading) * LENGTH * 0.58;
    return [
      pose,
      {
        dots: [0, 1, 2].map((n) => {
          const age = (k / frames + n / 3) % 1;
          return [
            tailX - Math.cos(heading) * age * 10,
            CY - 22 + 44 * hash(n * 3.1 + Math.floor(k / frames + n / 3)) + 4 * Math.sin(TAU * age),
            2 + 2 * (1 - age),
            1 - age,
          ] as const;
        }),
      },
    ];
  });

/** Needs you: the koi lifts its head to the surface, fins waving, rings spreading from its mouth. */
const wave: Frames = Array.from({ length: 4 }, (_, k) => {
  const pose = {
    ...base,
    heading: -0.5,
    bend: -0.35,
    phase: (TAU * k) / 4,
    sway: 0.05,
    fins: 1.25,
    flap: k % 2 ? 0.55 : -0.05,
    y: CY + 10,
  };
  const [mx, my] = mouth(pose);
  return [
    pose,
    {
      rings: [
        [mx + 4, my - 2, 6 + k * 7, 1],
        [mx + 4, my - 2, 34 + k * 7, 0.65 - k * 0.12],
      ],
    },
  ];
});

/** A finish: a leap clear of the water (bigger, its shadow left behind) and a splash. */
const leap: Frames = [0.15, 0.6, 1, 0.55, 0].map((lift, k) => [
  {
    ...base,
    length: LENGTH * (0.94 + 0.08 * lift),
    lift,
    y: CY - 16 * lift,
    bend: [0.3, 0.75, 0, -0.6, 0][k]!,
    phase: k * 1.3,
    sway: 0.03,
    fins: 1.15,
    flap: 0.3,
  },
  k >= 3
    ? {
        rings: [[CX, CY + 4, 22 + (k - 3) * 26, 1 - (k - 3) * 0.3]],
        dots: Array.from({ length: 7 }, (_, n) => {
          const a = (TAU * n) / 7 + 0.4;
          const r = 34 + (k - 3) * 24;
          return [CX + Math.cos(a) * r, CY + 4 + Math.sin(a) * r * 0.75, 3, 1] as const;
        }),
      }
    : {},
]);

/** A failure: the koi shudders, rolls onto its side and greys, bubbles rising. */
const fail: Frames = Array.from({ length: 8 }, (_, k) => {
  const t = k / 7;
  return [
    {
      ...base,
      phase: k * 2.1,
      sway: 0.08 * (1 - t) + 0.015,
      width: 1 - 0.42 * smooth(0.1, 0.7, t),
      light: 1 - 0.25 * t,
      color: 1 - 0.75 * t,
      fins: 1 - 0.55 * t,
      x: CX + (k < 3 ? (k % 2 ? 3 : -3) : 0),
      bend: 0.35 * smooth(0.2, 1, t),
    },
    {
      dots: [0, 1].map((n) => {
        const age = (t + n * 0.5) % 1;
        return [CX + 50 + n * 12, CY - 18 - age * 44, 2.5 + 2 * age, 1 - 0.5 * age] as const;
      }),
    },
  ];
});

/** Waiting (unused by P3 but part of the format): resting, a bubble now and then. */
const rest: Frames = Array.from({ length: 6 }, (_, k) => [
  { ...base, phase: (TAU * k) / 6, sway: 0.03, fins: 0.8 },
  { dots: [[CX + 76, CY - 14 - k * 8, 2.5 + k * 0.4, 1 - k * 0.12]] },
]);

/** Review: hovering, looking one way, then the other. */
const look: Frames = [0, -0.22, -0.32, -0.1, 0.22, 0.1].map((turn, k) => [
  { ...base, heading: turn, bend: -turn * 0.9, phase: k, sway: 0.035 },
]);

function rowsFor(facing: Facing): ReadonlyArray<Frames> {
  const face = (frames: Frames): Frames =>
    frames.map(([pose, extra]) => [facePose(pose, facing), faceExtra(extra ?? {}, facing)]);
  // Cursor curiosity: 16 directions clockwise from up, the same in both atlases.
  const toward = Array.from({ length: 16 }, (_, d) => {
    const heading = -Math.PI / 2 + (TAU * d) / 16;
    return [{ ...base, heading, x: CX, y: CELL_H / 2, length: 150, phase: d }] as const;
  });
  return [
    face(idle),
    swim(8, 0),
    swim(8, Math.PI),
    face(wave),
    face(leap),
    face(fail),
    face(rest),
    face(swim(6)),
    face(look),
    toward.slice(0, 8),
    toward.slice(8),
  ];
}

function renderAtlas(facing: Facing): Buffer {
  const atlas = Buffer.alloc(W * H * 4);
  for (const [row, frames] of rowsFor(facing).entries()) {
    for (const [column, [pose, extra]] of frames.entries())
      drawFrame(atlas, column, row, pose, extra);
  }
  return atlas;
}

const raw = { raw: { width: W, height: H, channels: 4 as const } };
const left = renderAtlas(1);
const right = renderAtlas(-1);
const webp = (buffer: Buffer, width = W, height = H) =>
  sharp(buffer, { raw: { width, height, channels: 4 } })
    .webp({ lossless: true, effort: 6 })
    .toBuffer();
const thumbnail = await sharp(left, raw)
  // The idle koi, cropped to the fish so it fills a small preview.
  .extract({ left: 6, top: 52, width: 180, height: 116 })
  .webp({ lossless: true, effort: 6 })
  .toBuffer();

const manifest = {
  schemaVersion: 1,
  id: "koi",
  displayName: "Koi",
  description:
    "A koi from the Koi theme's pond, drawn in dots and glyphs. Surfaces when a thread needs you.",
  petVersion: "1.0.0",
  spriteVersionNumber: 2,
  atlases: { left: "spritesheet-left.webp", right: "spritesheet-right.webp" },
  thumbnail: "thumbnail.webp",
  timingProfile: "codex-v2",
};
const zip = new JSZip();
const date = new Date("2000-01-01T00:00:00Z");
zip.file("pet.json", `${JSON.stringify(manifest, null, 2)}\n`, { date });
zip.file("spritesheet-left.webp", await webp(left), { date });
zip.file("spritesheet-right.webp", await webp(right), { date });
zip.file("thumbnail.webp", thumbnail, { date });
NodeFS.writeFileSync(
  OUT,
  await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", platform: "UNIX" }),
);
console.log(`wrote ${OUT}`);

if (previewDir) {
  NodeFS.mkdirSync(previewDir, { recursive: true });
  for (const [name, buffer] of [
    ["left", left],
    ["right", right],
  ] as const) {
    await sharp(buffer, raw)
      .png()
      .toFile(NodePath.join(previewDir, `koi-atlas-${name}.png`));
  }
}
