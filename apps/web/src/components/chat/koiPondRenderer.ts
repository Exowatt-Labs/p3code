// The Koi theme's pond: koi, ripples and lily pads drawn as a dither + ASCII character field on one
// canvas behind the chat. Everything is a function of the pond time, so a still frame is one draw.
// Each frame computes a brightness and a material per cell and redraws only the cells whose
// character changed, from a pre-rendered atlas.

/** CSS px per character cell. */
const CELL = 7;
/** 0 is empty, 1-4 are halftone dots, 5-10 are characters of rising weight. */
const LEVELS = 11;
const GLYPHS = ["+", "=", "*", "#", "%", "@"];

const WATER = 0;
const RIPPLE = 1;
const WHITE = 2;
const RED = 3;
const ORANGE = 4;
const GOLD = 5;
const SUMI = 6;
const ASAGI = 7;
const PAD = 8;
const FLOWER = 9;
const MATERIALS: ReadonlyArray<readonly [color: string, alpha: number]> = [
  ["#a9bacb", 0.82],
  ["#b9cadb", 0.75],
  ["#efe8dc", 1],
  ["#de5a35", 1],
  ["#ec8c46", 1],
  ["#ebbf63", 1],
  ["#5b6272", 1],
  ["#86a1c4", 1],
  ["#79a874", 0.9],
  ["#f2b7c7", 1],
];

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

interface Koi {
  /** Body length in CSS px. */
  readonly length: number;
  readonly base: number;
  readonly fin: number;
  /** Patches over the base, chosen by noise in the fish's own coordinates. */
  readonly patches: ReadonlyArray<readonly [material: number, threshold: number, scale: number]>;
  /** A round red spot on the head. */
  readonly tancho?: boolean;
  /** Blue-gray back with orange flanks. */
  readonly asagi?: boolean;
  readonly depth: number;
  readonly seed: number;
}

/** A koi placed in a band: its own vertical stretch (zone) of that band's water. */
type Swimmer = Koi & { zone: number; zones: number };
/** What the swim path needs to know about a koi. */
export type KoiSwimmer = Pick<Swimmer, "length" | "seed" | "zone" | "zones">;

// Deeper fish first, so nearer ones swim over them. KOI_ORDER is who shows when only a few fit.
const KOI: ReadonlyArray<Koi> = [
  {
    length: 178,
    base: ORANGE,
    fin: ORANGE,
    patches: [],
    depth: 0.84,
    seed: 3,
  },
  {
    length: 128,
    base: SUMI,
    fin: SUMI,
    patches: [
      [RED, 0.5, 4.5],
      [WHITE, 0.66, 6.5],
    ],
    depth: 0.9,
    seed: 17,
  },
  {
    length: 136,
    base: ASAGI,
    fin: WHITE,
    patches: [],
    asagi: true,
    depth: 0.93,
    seed: 29,
  },
  {
    length: 149,
    base: WHITE,
    fin: WHITE,
    patches: [[RED, 0.52, 3.6]],
    depth: 0.96,
    seed: 41,
  },
  {
    length: 115,
    base: WHITE,
    fin: WHITE,
    patches: [[SUMI, 0.67, 7.5]],
    depth: 0.98,
    seed: 53,
  },
  {
    length: 123,
    base: WHITE,
    fin: WHITE,
    patches: [],
    tancho: true,
    depth: 1,
    seed: 67,
  },
  {
    length: 157,
    base: GOLD,
    fin: GOLD,
    patches: [],
    depth: 1,
    seed: 79,
  },
];

const KOI_ORDER = [0, 3, 6, 2, 5, 1, 4];

/** Lily pads: [side 0 left / 1 right, share of the gap beside the lane, y share, radius px, flower]. */
const PADS: ReadonlyArray<readonly [number, number, number, number, boolean]> = [
  [0, 0.45, 0.22, 30, true],
  [0, 0.3, 0.8, 22, false],
  [1, 0.5, 0.74, 34, true],
];

const SPINE = 14;
const RIPPLE_PERIOD = 1.4;
const RIPPLE_LIFE = 4.6;

/** The moment a still frame shows: every fish is in the pond and a ripple is spreading. */
export const KOI_STILL_TIME = 64;

/** How many koi fit beside the lane in open water this wide: a whole fish or none. */
export function koiBandCapacity(width: number): number {
  return width >= 150 ? Math.floor(width / 75) : width >= 90 ? 1 : 0;
}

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
function fbm(x: number, y: number, seed: number): number {
  return (
    valueNoise(x, y, seed) * 0.5 +
    valueNoise(x * 2.03, y * 2.03, seed + 1) * 0.3 +
    valueNoise(x * 4.1, y * 4.1, seed + 2) * 0.2
  );
}
function smooth(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Distance swum by time t: about 0.2 body lengths a second, gliding a little faster and slower. */
export function koiSwum(koi: KoiSwimmer, t: number): number {
  return (
    0.2 *
    koi.length *
    (0.85 + 0.3 * hash(koi.seed + 0.5)) *
    (t + 2.3 * Math.sin(0.13 * t + koi.seed))
  );
}

/**
 * Where a koi's head is at time t, swimming the open water [left, right] (outward: -1 when the
 * lane is to its right, 1 when it is to its left). Each fish swims a long rounded loop up and down
 * its zone at a steady pace. The ends are half circles of at least 0.2 body lengths, so a turning
 * fish arcs instead of folding; the loop drifts slowly, and the body weaves a gentle S on the way.
 */
export function koiSwimPoint(
  koi: KoiSwimmer,
  left: number,
  right: number,
  height: number,
  outward: -1 | 1,
  t: number,
): readonly [number, number] {
  const L = koi.length;
  // Zones start below the pond's faded top edge, so no fish turns in the dim strip under the header.
  const zoneHeight = (height - 50) / koi.zones;
  const turn = Math.max(0.2 * L, Math.min(0.35 * L, (right - left) / 2 - 0.08 * L));
  const half = Math.max(0, Math.min(1.1 * L, zoneHeight / 2 - 30 - turn));
  const slackX = Math.max(0, (right - left) / 2 - turn - 0.08 * L);
  const slackY = Math.max(0, zoneHeight / 2 - 30 - turn - half);
  // Fish sharing a band keep to opposite sides of it; a lone fish leans away from the lane.
  const lean = koi.zones > 1 ? (koi.zone % 2 ? 0.55 : -0.55) : outward * 0.4;
  const cx =
    (left + right) / 2 +
    slackX * Math.max(-1, Math.min(1, lean + 0.4 * Math.sin(0.021 * t + koi.seed)));
  const cy = 50 + (koi.zone + 0.5) * zoneHeight + slackY * Math.sin(0.017 * t + koi.seed * 1.3);
  const swum = koiSwum(koi, t);
  const loop = 4 * half + 2 * Math.PI * turn;
  const along = (hash(koi.seed) < 0.5 ? 1 : -1) * swum + hash(koi.seed + 0.2) * loop;
  const u = ((along % loop) + loop) % loop;
  const weave = 0.05 * L * Math.sin((2 * Math.PI * swum) / (1.7 * L) + koi.seed);
  let x: number;
  let y: number;
  if (u < 2 * half) {
    x = cx + turn;
    y = cy - half + u;
  } else if (u < 2 * half + Math.PI * turn) {
    const a = (u - 2 * half) / turn;
    x = cx + turn * Math.cos(a);
    y = cy + half + turn * Math.sin(a);
  } else if (u < 4 * half + Math.PI * turn) {
    x = cx - turn;
    y = cy + half - (u - 2 * half - Math.PI * turn);
  } else {
    const a = Math.PI + (u - 4 * half - Math.PI * turn) / turn;
    x = cx + turn * Math.cos(a);
    y = cy - half + turn * Math.sin(a);
  }
  return [x + weave, y];
}

/** Half-width of the body (as a share of its length) at s, 0 at the snout to 1 at the tail tip. */
function bodyRadius(s: number): number {
  if (s < 0.18) return 0.125 * Math.sqrt(Math.max(0, s / 0.18));
  if (s < 0.34) return 0.125 + 0.015 * Math.sin(((s - 0.18) / 0.16) * Math.PI);
  if (s < 0.84) return 0.04 + 0.085 * (0.5 + 0.5 * Math.cos(((s - 0.34) / 0.5) * Math.PI));
  return 0.04;
}

export interface KoiPondRenderer {
  /** Sizes the canvas to a CSS box and redraws on the next draw. */
  resize(width: number, height: number, devicePixelRatio: number): void;
  /** The chat lane in canvas CSS px; the pond fades out under it. `cover` is where an opaque card
   *  starts on the right (the thread details card), so no fish swims under it. */
  setLane(left: number, width: number, cover?: number): void;
  draw(time: number): void;
}

export function createKoiPondRenderer(canvas: HTMLCanvasElement): KoiPondRenderer {
  const context = canvas.getContext("2d", { alpha: true });
  let cols = 0;
  let rows = 0;
  let cellPx = 0;
  let width = 0;
  let height = 0;
  // Unknown until the first setLane; nothing draws before it.
  let laneLeft = Number.NaN;
  let laneWidth = Number.NaN;
  let cover = Number.POSITIVE_INFINITY;
  /** The open water beside the lane, [left, right] in px, and which koi swim in which. */
  let bands: Array<readonly [number, number]> = [];
  let swimmers: Array<readonly [Swimmer, number]> = [];
  let atlas: HTMLCanvasElement | null = null;
  let cloud = new Float32Array(0);
  let mask = new Float32Array(0);
  let water = new Float32Array(0);
  let bright = new Float32Array(0);
  let material = new Uint8Array(0);
  let shown = new Int16Array(0);
  let colWave = new Float32Array(0);
  let rowWave = new Float32Array(0);
  let diagWave = new Float32Array(0);
  const spineX = new Float32Array(SPINE);
  const spineY = new Float32Array(SPINE);
  const sway = new Float32Array(SPINE);

  const buildAtlas = () => {
    atlas = document.createElement("canvas");
    atlas.width = LEVELS * cellPx;
    atlas.height = MATERIALS.length * cellPx;
    const ctx = atlas.getContext("2d");
    if (!ctx) return;
    ctx.font = `600 ${Math.round(cellPx * 1.12)}px ui-monospace, "SF Mono", Menlo, Consolas, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const [row, [color, alpha]] of MATERIALS.entries()) {
      ctx.fillStyle = color;
      for (let level = 1; level < LEVELS; level++) {
        const x = level * cellPx;
        const y = row * cellPx;
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, cellPx, cellPx);
        ctx.clip();
        if (level <= 4) {
          // Dither: one dot per cell that grows and brightens with the level, like a halftone.
          const dot = Math.max(1, Math.round(cellPx * (0.2 + 0.08 * level)));
          ctx.globalAlpha = alpha * (0.45 + 0.14 * level);
          const at = Math.round((cellPx - dot) / 2);
          ctx.fillRect(x + at, y + at, dot, dot);
        } else {
          ctx.globalAlpha = alpha * (0.78 + 0.044 * (level - 5));
          ctx.fillText(GLYPHS[level - 5] ?? "@", x + cellPx / 2, y + cellPx / 2 + cellPx * 0.06);
        }
        ctx.restore();
      }
    }
  };

  const buildFields = () => {
    const count = cols * rows;
    if (cloud.length !== count) {
      cloud = new Float32Array(count);
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          cloud[y * cols + x] = smooth(0.36, 0.62, fbm((x * CELL) / 170, (y * CELL) / 140, 5));
        }
      }
    }
    mask = new Float32Array(count);
    water = new Float32Array(count);
    const laneCenter = laneLeft + laneWidth / 2;
    const laneHalf = laneWidth / 2;
    // The water thins toward the lane over about half the open space on that side.
    const thinLeft = Math.min(150, Math.max(50, laneLeft * 0.55));
    const thinRight = Math.min(
      150,
      Math.max(50, (Math.min(width, cover) - laneLeft - laneWidth) * 0.55),
    );
    // The fade line's wander stays within 30% of the open width, so a narrow side keeps a full core.
    const pushLeft = Math.min(1, (laneLeft * 0.3) / 132);
    const pushRight = Math.min(1, ((Math.min(width, cover) - laneLeft - laneWidth) * 0.3) / 132);
    // A narrow side fades over a shorter run, so a fish in it stays whole (the water's fade is apart).
    const rampLeft = Math.min(56, Math.max(28, laneLeft * 0.3));
    const rampRight = Math.min(
      56,
      Math.max(28, (Math.min(width, cover) - laneLeft - laneWidth) * 0.3),
    );
    for (let y = 0; y < rows; y++) {
      const py = y * CELL + CELL / 2;
      // No straight cut under the header either.
      const top = smooth(0, 80, py);
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        const px = x * CELL + CELL / 2;
        // Px past a line 16px outside the lane edge. Noise only pushes that line outward, a few
        // hundred px down the page and frayed at small scale, so the pond dissolves in clouds and
        // never reaches the text.
        const side = px < laneCenter ? 0 : 40;
        const outside =
          Math.abs(px - laneCenter) -
          laneHalf -
          16 -
          (Math.max(0, fbm(py / 260, side + 0.5, 21) - 0.4) * 150 +
            Math.max(0, fbm(px / 70, py / 70, 9) - 0.4) * 70) *
            (side ? pushRight : pushLeft);
        mask[i] = smooth(0, side ? rampRight : rampLeft, outside) * top;
        // Halftone clouds with dark gaps between them, thinning toward the lane. Kept under the first
        // dot level, so the ordered dither switches dots on and off: density carries the fade.
        const grain = 0.85 + 0.3 * hash(i * 0.618);
        water[i] = Math.min(
          0.1,
          0.13 * (cloud[i] ?? 0) * grain * smooth(0, side ? thinRight : thinLeft, outside) * top,
        );
      }
    }
    // The open water beside the lane on each side, short of the fade and of an opaque card.
    bands = [
      [0, laneLeft - 28],
      [laneLeft + laneWidth + 28, Math.min(width, cover)],
    ];
    // Fish only where a whole koi fits: a 150px band takes two, a 90px sliver one small one.
    const capacity = bands.map(([left, right]) => koiBandCapacity(right - left));
    const perBand = bands.map(() => 0);
    const chosen: Array<readonly [number, number]> = [];
    for (const index of KOI_ORDER) {
      // Each next fish goes to the band with the most water per fish that still has room.
      let band = -1;
      for (let b = 0; b < bands.length; b++) {
        if ((perBand[b] ?? 0) >= (capacity[b] ?? 0)) continue;
        const share = (b: number) =>
          ((bands[b]?.[1] ?? 0) - (bands[b]?.[0] ?? 0)) / ((perBand[b] ?? 0) + 1);
        if (band < 0 || share(b) > share(band)) band = b;
      }
      if (band < 0) break;
      perBand[band] = (perBand[band] ?? 0) + 1;
      chosen.push([index, band]);
    }
    const seen = bands.map(() => 0);
    swimmers = chosen
      .toSorted(([a], [b]) => a - b)
      .map(([index, band]) => {
        const koi = KOI[index] ?? KOI[0]!;
        const [left, right] = bands[band] ?? [0, 0];
        // Fish sharing a band each keep to their own stretch of it, so they never stack up.
        const zone = seen[band] ?? 0;
        seen[band] = zone + 1;
        // A narrow band gets a smaller fish, so it can turn inside it (see pathAt).
        const length = Math.min(koi.length, Math.max(100, (right - left) * 0.75));
        return [{ ...koi, length, zone, zones: perBand[band] ?? 1 }, band] as const;
      });
  };

  /** Each fish keeps 20px clear of the lane side of its band, where the pond fades. */
  const pathAt = (koi: Swimmer, band: number, t: number): readonly [number, number] => {
    const [left, right] = bands[band] ?? [0, width];
    return band === 0
      ? koiSwimPoint(koi, left, right - 20, height, -1, t)
      : koiSwimPoint(koi, left + 20, right, height, 1, t);
  };

  /** Lays the spine along the path the head just swam, at equal arc lengths, then undulates it. */
  const layoutSpine = (koi: Swimmer, band: number, t: number) => {
    const step = koi.length / (SPINE - 1);
    let [hx, hy] = pathAt(koi, band, t);
    spineX[0] = hx;
    spineY[0] = hy;
    let k = 1;
    let since = 0;
    let lastDx = -1;
    let lastDy = 0;
    for (let n = 1; n < 400 && k < SPINE; n++) {
      const [qx, qy] = pathAt(koi, band, t - n * 0.1);
      const d = Math.hypot(qx - hx, qy - hy);
      if (d > 1e-6) {
        lastDx = (qx - hx) / d;
        lastDy = (qy - hy) / d;
      }
      since += d;
      while (since >= step && k < SPINE) {
        since -= step;
        spineX[k] = qx - lastDx * since;
        spineY[k] = qy - lastDy * since;
        k++;
      }
      hx = qx;
      hy = qy;
    }
    // A stalled head (never in practice) trails its body straight back.
    for (; k < SPINE; k++) {
      spineX[k] = (spineX[k - 1] ?? 0) + lastDx * step;
      spineY[k] = (spineY[k - 1] ?? 0) + lastDy * step;
    }
    // One tail beat per 0.4 body lengths swum, so the tail never beats faster than the fish moves.
    const phase = (2 * Math.PI * koiSwum(koi, t)) / (0.4 * koi.length) + koi.seed;
    for (let i = 0; i < SPINE; i++) {
      const s = i / (SPINE - 1);
      sway[i] = koi.length * 0.05 * (0.2 + 0.8 * s * s) * Math.sin(phase - s * 5.2);
    }
    for (let i = 0; i < SPINE; i++) {
      const a = Math.max(0, i - 1);
      const b = Math.min(SPINE - 1, i + 1);
      const tx = (spineX[a] ?? 0) - (spineX[b] ?? 0);
      const ty = (spineY[a] ?? 0) - (spineY[b] ?? 0);
      const len = Math.hypot(tx, ty) || 1;
      const o = sway[i] ?? 0;
      spineX[i] = (spineX[i] ?? 0) - (ty / len) * o;
      spineY[i] = (spineY[i] ?? 0) + (tx / len) * o;
    }
  };

  const paintKoi = (koi: Swimmer, band: number, t: number) => {
    layoutSpine(koi, band, t);
    const L = koi.length;
    const reach = L * 0.24;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < SPINE; i++) {
      const x = spineX[i] ?? 0;
      const y = spineY[i] ?? 0;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    const x0 = Math.max(0, Math.floor((minX - reach) / CELL));
    const x1 = Math.min(cols - 1, Math.ceil((maxX + reach) / CELL));
    const y0 = Math.max(0, Math.floor((minY - reach) / CELL));
    const y1 = Math.min(rows - 1, Math.ceil((maxY + reach) / CELL));
    const finFlap =
      0.75 + 0.25 * Math.sin((0.7 * 2 * Math.PI * koiSwum(koi, t)) / (0.4 * L) + koi.seed);
    for (let cy = y0; cy <= y1; cy++) {
      const py = cy * CELL + CELL / 2;
      for (let cx = x0; cx <= x1; cx++) {
        const px = cx * CELL + CELL / 2;
        let best = Infinity;
        let bestS = 0;
        let bestSide = 0;
        for (let i = 0; i < SPINE - 1; i++) {
          const ax = spineX[i] ?? 0;
          const ay = spineY[i] ?? 0;
          const bx = (spineX[i + 1] ?? 0) - ax;
          const by = (spineY[i + 1] ?? 0) - ay;
          const rx = px - ax;
          const ry = py - ay;
          const u = Math.min(1, Math.max(0, (rx * bx + ry * by) / (bx * bx + by * by || 1)));
          const dx = rx - bx * u;
          const dy = ry - by * u;
          const d = dx * dx + dy * dy;
          if (d < best) {
            best = d;
            // Past the tail tip counts as off the fish, so the fin never grows a round cap.
            bestS = i === SPINE - 2 && u >= 1 ? 2 : (i + u) / (SPINE - 1);
            bestSide = bx * ry - by * rx;
          }
        }
        const dist = Math.sqrt(best) / L;
        const s = bestS;
        const r = bodyRadius(s);
        let b = 0;
        let mat = koi.base;
        if (s <= 0.86 && dist <= r) {
          const across = dist / r;
          const vn = (bestSide < 0 ? -1 : 1) * across;
          // Round body, rows of scales, and the dorsal fin as a fainter line down the back.
          const scales = Math.sin(s * L * 0.55) * Math.sin(vn * 4.2);
          const dorsal = across < 0.14 && s > 0.3 && s < 0.7 ? 0.16 : 0;
          b = 0.56 + 0.34 * Math.sqrt(1 - across * across) + 0.1 * scales - dorsal;
          if (koi.asagi && across > 0.62 && s > 0.12 && s < 0.6) mat = ORANGE;
          for (const [patch, threshold, scale] of koi.patches) {
            if (s > 0.05 && s < 0.82 && valueNoise(s * scale, vn * 1.3, koi.seed) > threshold) {
              mat = patch;
            }
          }
          if (koi.tancho && Math.hypot((s - 0.1) * 1.6, dist) < 0.075) mat = RED;
          // Eyes.
          if (s > 0.06 && s < 0.11 && across > 0.55 && across < 0.95) {
            mat = SUMI;
            b = 0.85;
          }
        } else if (s > 0.8 && s <= 1) {
          // Caudal fin: a forked fan past the peduncle.
          const spread = 0.035 + 0.12 * smooth(0.84, 1, s);
          const fork = s > 0.94 && dist < (s - 0.94) * 1.2;
          if (dist <= spread && !fork) {
            b = 0.54 * (1 - 0.3 * (dist / spread));
            mat = koi.fin;
          }
        } else if (s > 0.18 && s < 0.4) {
          // Pectoral fins, flapping slowly.
          const fin = 0.13 * finFlap * Math.sin(((s - 0.18) / 0.22) * Math.PI) ** 0.7;
          if (dist > r && dist < r + fin) {
            b = 0.3;
            mat = koi.fin;
          }
        }
        if (b <= 0) continue;
        const i = cy * cols + cx;
        bright[i] = b * koi.depth * (mask[i] ?? 0);
        material[i] = mat;
      }
    }
  };

  const paintRipples = (t: number) => {
    for (
      let n = Math.floor((t - RIPPLE_LIFE) / RIPPLE_PERIOD);
      n <= Math.floor(t / RIPPLE_PERIOD);
      n++
    ) {
      if (hash(n) > 0.6) continue;
      const born = (n + hash(n + 0.37) * 0.8) * RIPPLE_PERIOD;
      const age = t - born;
      if (age < 0 || age > RIPPLE_LIFE) continue;
      // A koi kissing the surface, or a drop anywhere in the open water; only where the pond shows.
      const swimmer =
        hash(n + 0.53) < 0.5 ? swimmers[Math.floor(hash(n + 0.71) * swimmers.length)] : undefined;
      const band = bands[hash(n + 0.19) < 0.5 ? 0 : 1] ?? [0, 0];
      if (!swimmer && band[1] - band[0] < 60) continue;
      const [ox, oy] = swimmer
        ? pathAt(swimmer[0], swimmer[1], born)
        : [band[0] + (band[1] - band[0]) * hash(n + 0.91), height * (0.1 + 0.8 * hash(n + 0.29))];
      const originCell =
        Math.floor(Math.min(rows - 1, Math.max(0, oy / CELL))) * cols +
        Math.floor(Math.min(cols - 1, Math.max(0, ox / CELL)));
      if ((mask[originCell] ?? 0) < 0.4) continue;
      const radius = 5 + age * 21;
      const amp = (0.85 + 0.3 * Math.exp(-age * 1.5)) * (1 - age / RIPPLE_LIFE) ** 1.3;
      const outer = radius + 8;
      const x0 = Math.max(0, Math.floor((ox - outer) / CELL));
      const x1 = Math.min(cols - 1, Math.ceil((ox + outer) / CELL));
      const y0 = Math.max(0, Math.floor((oy - outer) / CELL));
      const y1 = Math.min(rows - 1, Math.ceil((oy + outer) / CELL));
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const d = Math.hypot(cx * CELL + CELL / 2 - ox, cy * CELL + CELL / 2 - oy);
          const ring =
            Math.exp(-(((d - radius) / 5.5) ** 2)) +
            (age > 0.6 ? 0.55 * Math.exp(-(((d - radius * 0.6) / 4) ** 2)) : 0);
          const i = cy * cols + cx;
          const b = amp * ring * (mask[i] ?? 0);
          if (b > (bright[i] ?? 0)) {
            bright[i] = b;
            material[i] = RIPPLE;
          }
        }
      }
    }
  };

  const paintPads = (t: number) => {
    for (const [index, [side, share, yShare, size, flower]] of PADS.entries()) {
      const band = bands[side];
      if (!band || band[1] - band[0] < 60) continue;
      const radius = Math.min(size, (band[1] - band[0]) * 0.28);
      const baseX = band[0] + (band[1] - band[0]) * share;
      const ox = baseX + 14 * Math.sin(0.05 * t + index * 1.7);
      const oy = yShare * height + 10 * Math.cos(0.041 * t + index * 2.3);
      const turn = index * 1.9 + 0.12 * Math.sin(0.03 * t + index);
      const x0 = Math.max(0, Math.floor((ox - radius) / CELL));
      const x1 = Math.min(cols - 1, Math.ceil((ox + radius) / CELL));
      const y0 = Math.max(0, Math.floor((oy - radius) / CELL));
      const y1 = Math.min(rows - 1, Math.ceil((oy + radius) / CELL));
      const fx = ox + radius * 0.3 * Math.cos(turn + 2.4);
      const fy = oy + radius * 0.3 * Math.sin(turn + 2.4);
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const dx = cx * CELL + CELL / 2 - ox;
          const dy = cy * CELL + CELL / 2 - oy;
          const d = Math.hypot(dx, dy);
          if (d > radius) continue;
          const angle = Math.atan2(dy, dx) - turn;
          const notch = Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle))) < 0.42;
          if (notch && d > radius * 0.12) continue;
          const i = cy * cols + cx;
          const vein = Math.cos(angle * 9) > 0.85 ? -0.1 : 0;
          let b = 0.54 + 0.26 * (d / radius) ** 3 + vein;
          let mat = PAD;
          if (flower && Math.hypot(cx * CELL + CELL / 2 - fx, cy * CELL + CELL / 2 - fy) < 10) {
            b =
              0.78 +
              0.2 * (1 - Math.hypot(cx * CELL + CELL / 2 - fx, cy * CELL + CELL / 2 - fy) / 10);
            mat = FLOWER;
          }
          bright[i] = b * (mask[i] ?? 0);
          material[i] = mat;
        }
      }
    }
  };

  return {
    resize(nextWidth, nextHeight, devicePixelRatio) {
      const nextCellPx = Math.max(4, Math.round(CELL * devicePixelRatio));
      const nextCols = Math.ceil(nextWidth / CELL);
      const nextRows = Math.ceil(nextHeight / CELL);
      width = nextWidth;
      height = nextHeight;
      if (nextCols === cols && nextRows === rows && nextCellPx === cellPx) return;
      const atlasStale = nextCellPx !== cellPx;
      cols = nextCols;
      rows = nextRows;
      cellPx = nextCellPx;
      canvas.width = cols * cellPx;
      canvas.height = rows * cellPx;
      canvas.style.width = `${cols * CELL}px`;
      canvas.style.height = `${rows * CELL}px`;
      const count = cols * rows;
      bright = new Float32Array(count);
      material = new Uint8Array(count);
      shown = new Int16Array(count).fill(-1);
      cloud = new Float32Array(0);
      colWave = new Float32Array(cols);
      rowWave = new Float32Array(rows);
      diagWave = new Float32Array(cols + rows);
      if (atlasStale || !atlas) buildAtlas();
      if (!Number.isNaN(laneWidth)) buildFields();
    },
    setLane(left, laneWidthPx, coverLeft = Number.POSITIVE_INFINITY) {
      if (
        Math.abs(left - laneLeft) < 1 &&
        Math.abs(laneWidthPx - laneWidth) < 1 &&
        Math.abs(coverLeft - cover) < 1
      ) {
        return;
      }
      laneLeft = left;
      laneWidth = laneWidthPx;
      cover = coverLeft;
      if (cols === 0) return;
      buildFields();
      shown.fill(-1);
    },
    draw(t) {
      if (!context || !atlas || cols === 0 || Number.isNaN(laneWidth)) return;
      // Slow caustics: separable waves, so the shimmer costs one lookup per cell.
      for (let x = 0; x < cols; x++) colWave[x] = Math.sin(x * 0.36 + t * 0.33);
      for (let y = 0; y < rows; y++) rowWave[y] = Math.sin(y * 0.41 - t * 0.27);
      for (let n = 0; n < cols + rows; n++) diagWave[n] = Math.sin(n * 0.23 + t * 0.19);
      for (let y = 0; y < rows; y++) {
        const ry = rowWave[y] ?? 0;
        for (let x = 0; x < cols; x++) {
          const i = y * cols + x;
          const caustic = 0.5 + 0.25 * ((colWave[x] ?? 0) * ry + (diagWave[x + y] ?? 0));
          bright[i] = (water[i] ?? 0) * (0.8 + 0.2 * caustic);
          material[i] = WATER;
        }
      }
      paintRipples(t);
      for (const [koi, band] of swimmers) paintKoi(koi, band, t);
      paintPads(t);
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const i = y * cols + x;
          const dither = BAYER[(y & 3) * 4 + (x & 3)] ?? 0.5;
          const level = Math.min(LEVELS - 1, Math.floor((bright[i] ?? 0) * (LEVELS - 1) + dither));
          const key = level <= 0 ? 0 : (material[i] ?? 0) * LEVELS + level;
          if (key === shown[i]) continue;
          shown[i] = key;
          context.clearRect(x * cellPx, y * cellPx, cellPx, cellPx);
          if (level > 0) {
            context.drawImage(
              atlas,
              level * cellPx,
              (material[i] ?? 0) * cellPx,
              cellPx,
              cellPx,
              x * cellPx,
              y * cellPx,
              cellPx,
              cellPx,
            );
          }
        }
      }
    },
  };
}

/** Frame counters for perf checks and tests; plain numbers, nothing touches the DOM. */
export const koiPondStats = { frames: 0, drawMs: 0, maxDrawMs: 0 };

/**
 * Runs the pond at a capped frame rate. Reduced motion paints one still frame. The loop stops while
 * the document is hidden or after the window has been unfocused for a while, and picks up where it
 * left off. Returns a stop function; `repaint` redraws the current moment (after a resize).
 */
export function runKoiPondLoop(
  draw: (time: number) => void,
  { fps = 20, unfocusedPauseMs = 20_000 }: { fps?: number; unfocusedPauseMs?: number } = {},
): { stop: () => void; repaint: () => void } {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let time = KOI_STILL_TIME;
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let blurTimer: ReturnType<typeof setTimeout> | null = null;
  let idle = false;

  const paint = () => {
    const start = performance.now();
    draw(reducedMotion.matches ? KOI_STILL_TIME : time);
    const ms = performance.now() - start;
    koiPondStats.frames += 1;
    koiPondStats.drawMs += ms;
    koiPondStats.maxDrawMs = Math.max(koiPondStats.maxDrawMs, ms);
  };
  const shouldRun = () => !reducedMotion.matches && !document.hidden && !idle;
  const frame = () => {
    timer = null;
    const now = performance.now();
    time += Math.min(0.1, (now - last) / 1000);
    last = now;
    paint();
    if (shouldRun()) timer = setTimeout(frame, 1000 / fps);
  };
  const sync = () => {
    if (!shouldRun()) {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      return;
    }
    if (timer !== null) return;
    last = performance.now();
    timer = setTimeout(frame, 1000 / fps);
  };
  const armBlur = () => {
    if (blurTimer !== null) clearTimeout(blurTimer);
    blurTimer = setTimeout(() => {
      idle = true;
      sync();
    }, unfocusedPauseMs);
  };
  const onFocus = () => {
    if (blurTimer !== null) clearTimeout(blurTimer);
    blurTimer = null;
    idle = false;
    sync();
  };
  const onMotionChange = () => {
    paint();
    sync();
  };

  if (!document.hasFocus()) armBlur();
  document.addEventListener("visibilitychange", sync);
  window.addEventListener("focus", onFocus);
  window.addEventListener("blur", armBlur);
  reducedMotion.addEventListener("change", onMotionChange);
  paint();
  sync();

  return {
    stop() {
      if (timer !== null) clearTimeout(timer);
      if (blurTimer !== null) clearTimeout(blurTimer);
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", armBlur);
      reducedMotion.removeEventListener("change", onMotionChange);
    },
    repaint: paint,
  };
}
