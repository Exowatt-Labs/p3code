import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  KOI_STILL_TIME,
  type KoiSwimmer,
  koiBandCapacity,
  koiSwimPoint,
  runKoiPondLoop,
} from "./koiPondRenderer";

function stubPage({ reducedMotion = false, focused = true } = {}) {
  const media = Object.assign(new EventTarget(), { matches: reducedMotion });
  const page = Object.assign(new EventTarget(), {
    hidden: false,
    hasFocus: () => focused,
  });
  const win = Object.assign(new EventTarget(), { matchMedia: () => media });
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", win);
  return { media, page, win };
}

describe("runKoiPondLoop", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("paints one still frame under reduced motion and never animates", () => {
    stubPage({ reducedMotion: true });
    const draw = vi.fn();
    const loop = runKoiPondLoop(draw, { fps: 20 });
    vi.advanceTimersByTime(5_000);
    expect(draw.mock.calls).toEqual([[KOI_STILL_TIME]]);
    loop.repaint();
    expect(draw).toHaveBeenLastCalledWith(KOI_STILL_TIME);
    loop.stop();
  });

  it("animates at the capped rate, pauses while hidden and resumes where it left off", () => {
    const { page } = stubPage();
    const times: number[] = [];
    const loop = runKoiPondLoop((time) => times.push(time), { fps: 20 });
    vi.advanceTimersByTime(1_000);
    expect(times.length).toBeGreaterThanOrEqual(19);
    expect(times.length).toBeLessThanOrEqual(21);

    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    const whileVisible = times.length;
    vi.advanceTimersByTime(10_000);
    expect(times.length).toBe(whileVisible);

    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(1_000);
    expect(times.length).toBeGreaterThan(whileVisible + 15);
    // The pond's clock skipped the hidden 10 s instead of jumping the fish ahead.
    expect(times.at(-1)! - KOI_STILL_TIME).toBeLessThan(3);
    loop.stop();
  });

  it("pauses after the window has been unfocused for a while", () => {
    const { win } = stubPage();
    const draw = vi.fn();
    const loop = runKoiPondLoop(draw, { fps: 20, unfocusedPauseMs: 2_000 });
    win.dispatchEvent(new Event("blur"));
    vi.advanceTimersByTime(2_000);
    const atPause = draw.mock.calls.length;
    vi.advanceTimersByTime(5_000);
    expect(draw.mock.calls.length).toBe(atPause);

    win.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(1_000);
    expect(draw.mock.calls.length).toBeGreaterThan(atPause + 15);
    loop.stop();
    const atStop = draw.mock.calls.length;
    vi.advanceTimersByTime(1_000);
    expect(draw.mock.calls.length).toBe(atStop);
  });
});

describe("koiBandCapacity", () => {
  it("puts koi only where a whole fish fits", () => {
    expect([80, 100, 160, 300].map(koiBandCapacity)).toEqual([0, 1, 2, 4]);
  });
});

describe("koiSwimPoint", () => {
  // A lone small koi in the narrow strip beside the lane, and two sharing a wide band.
  const cases: Array<[KoiSwimmer, number]> = [
    [{ length: 100, seed: 3, zone: 0, zones: 1 }, 80],
    [{ length: 150, seed: 41, zone: 0, zones: 2 }, 180],
    [{ length: 136, seed: 29, zone: 1, zones: 2 }, 180],
  ];

  it.each(cases)(
    "swims at a steady pace, keeps its head in its water and never folds",
    (koi, right) => {
      const at = (t: number) => koiSwimPoint(koi, 0, right, 848, -1, t);
      for (let t = 0; t < 600; t += 0.5) {
        const [x, y] = at(t);
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(right);
        expect(y).toBeGreaterThan(50);
        expect(y).toBeLessThan(848);
        const [nx, ny] = at(t + 0.25);
        const speed = Math.hypot(nx - x, ny - y) / 0.25 / koi.length;
        expect(speed).toBeGreaterThan(0.05);
        expect(speed).toBeLessThan(0.45);
        // The body follows the path the head swam: walk back one body length and measure the chord.
        let swum = 0;
        let [px, py] = [x, y];
        let back = t;
        while (swum < koi.length) {
          back -= 0.05;
          const [qx, qy] = at(back);
          swum += Math.hypot(qx - px, qy - py);
          [px, py] = [qx, qy];
        }
        expect(Math.hypot(px - x, py - y) / koi.length).toBeGreaterThan(0.5);
      }
    },
  );
});
