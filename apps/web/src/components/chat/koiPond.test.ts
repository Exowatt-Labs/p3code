import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { KOI_STILL_TIME, koiBandCapacity, runKoiPondLoop } from "./koiPond";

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
