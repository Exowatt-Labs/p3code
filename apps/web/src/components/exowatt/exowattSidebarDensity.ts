import type { ExowattSidebarDensity } from "@t3tools/contracts/settings";

export type ExowattSidebarStreamSection = "pinned" | "active" | "snoozed" | "settled";
export type ExowattSidebarRowVariant = "card" | "slim";

/**
 * Density → row variant for the default sidebar. Upstream collapses only
 * parked rows (settled / snoozed) to the slim single-line variant; P3's
 * compact density collapses every row, comfortable keeps upstream's cards.
 */
export function resolveExowattSidebarRowVariant(
  section: ExowattSidebarStreamSection,
  density: ExowattSidebarDensity,
): ExowattSidebarRowVariant {
  if (density === "compact") return "slim";
  return section === "active" || section === "pinned" ? "card" : "slim";
}

/**
 * The tiny muted project label shown before the title on compact rows. It
 * only earns its space when the stream mixes projects: hidden when grouped by
 * project (the section header already says it) or scoped to one project.
 */
export function resolveExowattSidebarRowProjectPrefix(input: {
  readonly density: ExowattSidebarDensity;
  readonly groupByProject: boolean;
  readonly scopedToOneProject: boolean;
  readonly projectTitle: string | null;
  /** Nested rows can be rendered under another project's grouped section. */
  readonly forceCompact?: boolean;
}): string | null {
  if (
    input.density !== "compact" ||
    (!input.forceCompact && input.groupByProject) ||
    (!input.forceCompact && input.scopedToOneProject)
  ) {
    return null;
  }
  if (input.projectTitle === null) return null;
  // Titles like "MBX2 · Super Charles" share their leading environment part
  // across projects; in a 4.5rem prefix only the last segment distinguishes.
  const segments = input.projectTitle.split(" · ");
  const short = segments[segments.length - 1]?.trim() ?? "";
  return short.length > 0 ? short : input.projectTitle;
}
