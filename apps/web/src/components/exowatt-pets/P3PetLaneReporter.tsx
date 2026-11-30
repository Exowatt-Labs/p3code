import { useLayoutEffect, type RefObject } from "react";

import { observeResize } from "../../lib/observeResize";
import { reportP3PetLane } from "./petPlacement";

/** Reports the chat's text column to the pet, in viewport px, so it parks beside it. */
export function P3PetLaneReporter({
  canvasRef,
  laneLeft,
  laneWidth,
  cover,
}: {
  readonly canvasRef: RefObject<HTMLElement | null>;
  /** Canvas px. */
  readonly laneLeft: number;
  readonly laneWidth: number;
  readonly cover: { readonly left: number; readonly bottom: number } | null;
}) {
  const coverLeft = cover?.left;
  const coverBottom = cover?.bottom;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the measured chat lane to the pet overlay outside this tree.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || laneWidth <= 0) return;
    const report = () => {
      const box = canvas.getBoundingClientRect();
      reportP3PetLane({
        canvasLeft: box.left,
        canvasRight: box.right,
        canvasBottom: box.bottom,
        laneLeft: box.left + laneLeft,
        laneRight: box.left + laneLeft + laneWidth,
        cover:
          coverLeft === undefined || coverBottom === undefined
            ? null
            : { left: box.left + coverLeft, bottom: box.top + coverBottom },
      });
    };
    report();
    const stop = observeResize(canvas, report);
    return () => {
      stop();
      reportP3PetLane(null);
    };
  }, [canvasRef, laneLeft, laneWidth, coverLeft, coverBottom]);
  return null;
}
