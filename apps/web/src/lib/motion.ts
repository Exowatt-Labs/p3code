/**
 * The app's motion tokens (index.css, `@theme static`) for animations started from JS. Read live,
 * so reduced motion, which zeroes every duration in CSS, makes these instant too.
 */
export type MotionDuration = "press" | "hover" | "popup" | "exit" | "grow" | "shrink";
export type MotionEasing = "ui" | "drawer";

function token(name: string): string {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") return "";
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** Milliseconds; 0 under reduced motion or wherever index.css is not loaded. */
export function motionDuration(name: MotionDuration): number {
  const raw = token(`--transition-duration-${name}`);
  const value = Number.parseFloat(raw) * (raw.endsWith("ms") ? 1 : raw.endsWith("s") ? 1000 : 1);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function motionEasing(name: MotionEasing): string {
  return token(`--ease-${name}`) || "ease-out";
}
