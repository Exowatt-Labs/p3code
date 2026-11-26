import { describe, expect, it } from "vite-plus/test";

import { promptRevealKeyframes } from "./useComposerRestingTransition";

const hiddenAt = (keyframes: Keyframe[]) =>
  keyframes.map((frame) => [
    frame.offset,
    Number(/(\d+(?:\.\d+)?)px/.exec(String(frame.clipPath))![1]),
  ]);

describe("promptRevealKeyframes", () => {
  it("hides only what the growing card's footer still covers", () => {
    // Shift+Enter in the pill: one new 23px line, the card grows 60px, 8px gap above the footer.
    expect(hiddenAt(promptRevealKeyframes({ newLines: 23, growth: 60, gap: 8 }))).toEqual([
      [0, 23],
      [1 - 31 / 60, 23],
      [1 - 8 / 60, 0],
      [1, 0],
    ]);
  });

  it("never hides more than the new lines, and nothing once the card has room", () => {
    for (const frame of hiddenAt(promptRevealKeyframes({ newLines: 69, growth: 106, gap: 8 }))) {
      expect(frame[1]).toBeLessThanOrEqual(69);
    }
    expect(hiddenAt(promptRevealKeyframes({ newLines: 23, growth: 10, gap: 12 }))).toEqual([
      [0, 0],
      [1, 0],
    ]);
  });
});
