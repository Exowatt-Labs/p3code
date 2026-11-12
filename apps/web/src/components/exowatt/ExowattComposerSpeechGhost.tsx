// Exowatt: read-only mirror of the composer shown while dictating, with the live partial
// transcript as ghost text at its insertion point (see exowattSpeechGhost.ts). The composer
// hides its frozen editor underneath, so this is the one accessible copy of the draft.
import { useLayoutEffect, useRef } from "react";

import type { ExowattSpeechGhost } from "~/speech/exowattSpeechGhost";
import { textDirection, type TextDirection } from "~/textDirection";

/** Lines of the merged text, as the literal composer splits them, with a line without letters following the one above. */
function ghostParagraphs(text: string) {
  let offset = 0;
  let previous: TextDirection | null = null;
  return text.split("\n").map((line) => {
    const start = offset;
    offset += line.length + 1;
    const dir: TextDirection | null = textDirection(line) ?? previous;
    previous = dir;
    return { text: line, start, end: start + line.length, dir };
  });
}

export function ExowattComposerSpeechGhost(props: {
  readonly ghost: ExowattSpeechGhost;
  readonly className?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const markerRef = useRef<HTMLSpanElement>(null);
  const { text, start, end } = props.ghost;
  const paragraphs = ghostParagraphs(text);
  const markerIndex = Math.max(
    0,
    paragraphs.findIndex((paragraph) => end <= paragraph.end),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the DOM container so the newest dictated words stay in view
  useLayoutEffect(() => {
    const container = containerRef.current;
    const marker = markerRef.current;
    if (!container || !marker) return;
    const bottom = marker.offsetTop + marker.offsetHeight;
    if (bottom > container.scrollTop + container.clientHeight) {
      container.scrollTop = bottom - container.clientHeight;
    } else if (marker.offsetTop < container.scrollTop) {
      container.scrollTop = marker.offsetTop;
    }
  });

  return (
    <div
      ref={containerRef}
      data-testid="composer-speech-ghost"
      role="textbox"
      aria-readonly="true"
      aria-multiline="true"
      aria-label="Message draft with dictation in progress"
      className={props.className}
    >
      {paragraphs.map((paragraph, index) => {
        const local = (position: number) =>
          Math.max(0, Math.min(paragraph.text.length, position - paragraph.start));
        const ghostStart = local(start);
        const ghostEnd = Math.max(ghostStart, local(end));
        const empty = paragraph.text.length === 0;
        return (
          // oxlint-disable-next-line react/no-array-index-key -- positional lines of one text snapshot, never reordered
          <div key={index} dir={paragraph.dir ?? undefined}>
            {paragraph.text.slice(0, ghostStart)}
            <span
              data-testid="composer-speech-ghost-text"
              className="text-muted-foreground italic underline decoration-dotted decoration-1 underline-offset-4"
            >
              {paragraph.text.slice(ghostStart, ghostEnd)}
            </span>
            {index === markerIndex ? <span ref={markerRef} /> : null}
            {paragraph.text.slice(ghostEnd)}
            {empty ? <br /> : null}
          </div>
        );
      })}
    </div>
  );
}
