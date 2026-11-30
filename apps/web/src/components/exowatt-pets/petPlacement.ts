import type { PetPosition } from "./vendor/core/orientation";

/**
 * Where the chat's text sits on screen, so an unmoved pet parks in the empty gutter beside it
 * instead of over messages or the composer. Viewport px; reported by the chat canvas.
 */
export interface P3PetLane {
  /** The chat canvas. */
  readonly canvasLeft: number;
  readonly canvasRight: number;
  readonly canvasBottom: number;
  /** The text column: messages and composer. */
  readonly laneLeft: number;
  readonly laneRight: number;
  /** An opaque card on the canvas (thread details): its left edge and bottom. */
  readonly cover: { readonly left: number; readonly bottom: number } | null;
}

const MARGIN = 12;

/**
 * The bottom of the gutter right of the text (left if the right one is too narrow), or null when
 * neither fits the pet: then it hides rather than cover anything.
 */
export function resolveP3PetPark(
  lane: P3PetLane,
  pet: { readonly width: number; readonly height: number },
): PetPosition | null {
  const y = lane.canvasBottom - pet.height - MARGIN;
  const coverLeft =
    lane.cover !== null && lane.cover.bottom > y - MARGIN ? lane.cover.left : lane.canvasRight;
  const right = Math.min(lane.canvasRight, coverLeft) - MARGIN - pet.width;
  if (right >= lane.laneRight + MARGIN) return { x: right, y };
  const left = lane.canvasLeft + MARGIN;
  if (left + pet.width + MARGIN <= lane.laneLeft) return { x: left, y };
  return null;
}

let current: P3PetLane | null = null;
const listeners = new Set<() => void>();
const same = (a: P3PetLane | null, b: P3PetLane | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.canvasLeft === b.canvasLeft &&
    a.canvasRight === b.canvasRight &&
    a.canvasBottom === b.canvasBottom &&
    a.laneLeft === b.laneLeft &&
    a.laneRight === b.laneRight &&
    a.cover?.left === b.cover?.left &&
    a.cover?.bottom === b.cover?.bottom);

export const getP3PetLane = () => current;
export function reportP3PetLane(lane: P3PetLane | null) {
  if (same(current, lane)) return;
  current = lane;
  for (const listener of listeners) listener();
}
export function subscribeP3PetLane(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
