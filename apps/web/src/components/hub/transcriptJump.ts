/**
 * "Jump to source" for hub rows.
 *
 * The transcript is virtualized, so an activity that is far off screen has no
 * row in the DOM to scroll to. Rather than reach into the timeline's internals
 * from a side panel, this scrolls to the row when it is mounted and reports
 * false when it is not, which is what the caller needs to decide whether to
 * offer the affordance at all.
 */
export function transcriptRowElement(rowId: string): HTMLElement | null {
  if (typeof document === "undefined") return null;
  return document.querySelector<HTMLElement>(`[data-timeline-row-id="${CSS.escape(rowId)}"]`);
}

export function jumpToTranscriptRow(rowId: string | undefined): boolean {
  if (!rowId) return false;
  const element = transcriptRowElement(rowId);
  if (!element) return false;
  element.scrollIntoView({ block: "center" });
  // Brief, one-shot highlight: no repeating animation, so idle GPU stays idle.
  element.animate?.([{ backgroundColor: "var(--accent)" }, { backgroundColor: "transparent" }], {
    duration: 700,
    easing: "ease-out",
  });
  return true;
}
