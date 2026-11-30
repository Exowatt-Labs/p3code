import { describe, expect, it } from "vite-plus/test";

import { resolveP3PetPark, type P3PetLane } from "./petPlacement";

const pet = { width: 120, height: 130 };
// A 1440px window with a 256px sidebar: canvas 256-1440, an 832px text column in the middle.
const lane: P3PetLane = {
  canvasLeft: 256,
  canvasRight: 1440,
  canvasBottom: 900,
  laneLeft: 432,
  laneRight: 1264,
  cover: null,
};

describe("P3 pet parking", () => {
  it("sits at the bottom of the right gutter, clear of the text", () => {
    const at = resolveP3PetPark(lane, pet)!;
    expect(at).toEqual({ x: 1440 - 12 - 120, y: 900 - 130 - 12 });
    expect(at.x).toBeGreaterThanOrEqual(lane.laneRight);
  });

  it("uses the left gutter when the right one is too narrow, and hides when neither fits", () => {
    expect(resolveP3PetPark({ ...lane, laneLeft: 400, laneRight: 1380 }, pet)).toEqual({
      x: 256 + 12,
      y: 758,
    });
    expect(resolveP3PetPark({ ...lane, laneLeft: 300, laneRight: 1400 }, pet)).toBeNull();
  });

  it("avoids a details card that reaches down to it, and ignores one that ends above it", () => {
    const tall = { ...lane, laneLeft: 300, laneRight: 1100, cover: { left: 1150, bottom: 880 } };
    expect(resolveP3PetPark(tall, pet)).toBeNull();
    const short = { ...tall, cover: { left: 1150, bottom: 400 } };
    expect(resolveP3PetPark(short, pet)).toEqual({ x: 1308, y: 758 });
  });
});
