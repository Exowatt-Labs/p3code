import { describe, expect, it } from "vite-plus/test";

import { KOI_STILL_TIME, createKoiPondRenderer } from "./koiPondRenderer";

function inkShare(context: CanvasRenderingContext2D, x: number, width: number): number {
  const { data } = context.getImageData(x, 0, width, context.canvas.height);
  let alpha = 0;
  for (let i = 3; i < data.length; i += 4) alpha += data[i] ?? 0;
  return alpha / (width * context.canvas.height * 255);
}

describe("createKoiPondRenderer", () => {
  it("draws the pond toward the edges and leaves the chat lane calm", () => {
    const canvas = document.createElement("canvas");
    const pond = createKoiPondRenderer(canvas);
    pond.resize(1200, 800, 1);
    pond.setLane(240, 720);
    pond.draw(KOI_STILL_TIME);
    const context = canvas.getContext("2d")!;
    const edges = (inkShare(context, 0, 150) + inkShare(context, canvas.width - 150, 150)) / 2;
    const lane = inkShare(context, 400, 400);
    expect(edges).toBeGreaterThan(0.02);
    expect(lane).toBeLessThan(edges / 6);
  });

  it("draws nothing until it knows where the chat lane is", () => {
    const canvas = document.createElement("canvas");
    const pond = createKoiPondRenderer(canvas);
    pond.resize(600, 400, 1);
    pond.draw(KOI_STILL_TIME);
    expect(inkShare(canvas.getContext("2d")!, 0, canvas.width)).toBe(0);
  });
});
