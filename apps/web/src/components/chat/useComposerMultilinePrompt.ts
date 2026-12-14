import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { observeResize } from "../../lib/observeResize";

// What the slim grid adds around its body's text: 0.5rem surface padding and the body's 0.5rem
// side padding, on each side (index.css, [data-composer-slim]).
const SLIM_ROW_CHROME_PX = 4 * 8;
// The stacked layout returns to the slim row only once the prompt is about a word shorter than the
// row, so fixing a typo at the edge never flips the layout back and forth.
const SLIM_ROW_HYSTERESIS_PX = 64;

/** One line's width, or Infinity once the text wraps. */
function lineWidth(node: Node, range: Range, lineHeight: number): number {
  range.selectNodeContents(node);
  const bounds = range.getBoundingClientRect();
  return bounds.height > lineHeight + 1 ? Number.POSITIVE_INFINITY : bounds.width;
}

/** The room the prompt would have in the slim row, from the current layout either way. */
function slimRowTextWidth(body: HTMLElement, bodyContentWidth: number): number {
  const surface = body.parentElement;
  if (!surface) return bodyContentWidth;
  if (surface.hasAttribute("data-composer-slim")) return bodyContentWidth;
  const attach = surface.querySelector<HTMLElement>("[data-chat-composer-attach]");
  // The controls sit packed at the right edge of a row that stretches in the stacked layout.
  const actions = surface.querySelector<HTMLElement>("[data-chat-composer-actions]");
  let controlsLeft = actions?.getBoundingClientRect().right ?? 0;
  for (const control of actions?.querySelectorAll<HTMLElement>("button") ?? []) {
    const rect = control.getBoundingClientRect();
    if (rect.width > 0) controlsLeft = Math.min(controlsLeft, rect.left);
  }
  const controlsWidth = (actions?.getBoundingClientRect().right ?? 0) - controlsLeft;
  return (
    surface.clientWidth -
    SLIM_ROW_CHROME_PX -
    (attach?.getBoundingClientRect().width ?? 0) -
    controlsWidth -
    SLIM_ROW_HYSTERESIS_PX
  );
}

function measureComposerMultilinePrompt(
  body: HTMLElement,
): { multiline: boolean; wide: boolean } | null {
  const editor = body.querySelector<HTMLElement>('[data-testid="composer-editor"]');
  if (!editor || editor.clientWidth === 0) return null;

  const bodyStyle = getComputedStyle(body);
  const expandedWidth =
    body.clientWidth -
    Number.parseFloat(bodyStyle.paddingLeft) -
    Number.parseFloat(bodyStyle.paddingRight);
  const lineHeight = Number.parseFloat(getComputedStyle(editor).lineHeight);
  const range = document.createRange();
  range.selectNodeContents(editor);
  const bounds = range.getBoundingClientRect();

  // Measure against expanded width to prevent inline actions oscillating collapse.
  const multiline = bounds.height > lineHeight + 1 || bounds.width > expandedWidth + 1;
  // The editor range spans its full-width paragraph; the paragraph's contents give the text width.
  // An empty prompt shows a placeholder, which can be a long suggestion.
  const placeholder = body.querySelector("[data-composer-placeholder]");
  const textWidth = Math.max(
    lineWidth(editor.firstElementChild ?? editor, range, lineHeight),
    placeholder ? lineWidth(placeholder, range, lineHeight) : 0,
  );
  return { multiline, wide: multiline || textWidth > slimRowTextWidth(body, expandedWidth) - 1 };
}

/**
 * Whether the prompt wraps, whether it (or its placeholder) is too wide for the composer's slim
 * one-row layout, and the ref callback that measures both on the composer body.
 */
export function useComposerMultilinePrompt(): readonly [
  boolean,
  boolean,
  (body: HTMLElement | null) => (() => void) | undefined,
] {
  const [isMultiline, setIsMultiline] = useState(false);
  const [isWide, setIsWide] = useState(false);
  const measured = useRef<{ multiline: boolean; wide: boolean } | null>(null);
  const observeBody = (body: HTMLElement | null) => {
    if (!body) return;
    // Measuring reads layout, so one measurement per frame runs after all of the frame's DOM
    // writes instead of forcing a layout after each mutation.
    let frame: number | null = null;
    const measure = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        const next = measureComposerMultilinePrompt(body);
        const previous = measured.current;
        if (next === null) return;
        if (previous?.multiline === next.multiline && previous.wide === next.wide) return;
        measured.current = next;
        // Commits a layout switch before this frame paints, so the slim pill never shows a prompt
        // wrapped onto a second line (and jumps a line taller) before it grows into the card.
        flushSync(() => {
          setIsMultiline(next.multiline);
          setIsWide(next.wide);
        });
      });
    };
    measure();
    const editor = body.querySelector<HTMLElement>('[data-testid="composer-editor"]');
    // The controls too: a wider model label shrinks the slim row's room for the prompt.
    const actions = body.parentElement?.querySelector<HTMLElement>("[data-chat-composer-actions]");
    const stopObserving = observeResize(
      [body, ...(editor ? [editor] : []), ...(actions ? [actions] : [])],
      measure,
    );
    const mutationObserver = new MutationObserver(measure);
    mutationObserver.observe(body, { childList: true, characterData: true, subtree: true });
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      stopObserving();
      mutationObserver.disconnect();
    };
  };
  return [isMultiline, isWide, observeBody] as const;
}
