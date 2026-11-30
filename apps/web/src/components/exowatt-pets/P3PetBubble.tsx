import { useEffect, useRef, useSyncExternalStore, type CSSProperties } from "react";

import { cn } from "~/lib/utils";
import { p3PetBubbles, setP3PetShown, type P3PetBubble as Bubble } from "./petSignals";
import type { PetAnchor } from "./vendor/react/PetHost";

/** How long a bubble stays; hovering or focusing it restarts the count once, never holds it. */
export const P3_PET_BUBBLE_MS = { "needs-you": 12_000, finished: 6_000 } as const;

/**
 * A small speech bubble over the pet for another thread that needs you or finished.
 * One at a time, queued, always auto-dismissed, never focused by itself.
 */
export function P3PetBubble({ anchor }: { readonly anchor: PetAnchor }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the thread watcher a pet is on screen.
  useEffect(() => {
    setP3PetShown(true);
    return () => setP3PetShown(false);
  }, []);
  const bubbles = useSyncExternalStore(
    p3PetBubbles.subscribe,
    p3PetBubbles.snapshot,
    p3PetBubbles.snapshot,
  );
  const bubble = bubbles[0];

  return (
    <div aria-live="polite" className="pointer-events-none fixed inset-0 z-40">
      {bubble ? (
        <BubbleButton
          anchor={anchor}
          bubble={bubble}
          key={`${bubble.environmentId}:${bubble.threadId}:${bubble.kind}`}
          more={bubbles.length - 1}
        />
      ) : null}
    </div>
  );
}

function BubbleButton({
  anchor,
  bubble,
  more,
}: {
  readonly anchor: PetAnchor;
  readonly bubble: Bubble;
  readonly more: number;
}) {
  // A pointer that leaves without a pointerleave (window switch, the bubble moving) must not pin
  // the bubble open, so hover only restarts the count, once.
  const timer = useRef<{ id?: ReturnType<typeof setTimeout>; restarted: boolean }>({
    restarted: false,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-dismiss timer for the external bubble queue.
  useEffect(() => {
    const current = timer.current;
    current.id = setTimeout(() => p3PetBubbles.dismiss(bubble), P3_PET_BUBBLE_MS[bubble.kind]);
    return () => clearTimeout(current.id);
  }, [bubble]);
  const restart = () => {
    if (timer.current.restarted) return;
    timer.current.restarted = true;
    clearTimeout(timer.current.id);
    timer.current.id = setTimeout(
      () => p3PetBubbles.dismiss(bubble),
      P3_PET_BUBBLE_MS[bubble.kind],
    );
  };
  // The sprite cell has a little transparent headroom, so the bubble sits just above the ears.
  const headroom = anchor.height * 0.04;
  const below = anchor.y + headroom < 56;
  const onRight = anchor.x + anchor.width / 2 > anchor.viewportWidth / 2;
  const style: CSSProperties = {
    maxWidth: Math.min(240, anchor.viewportWidth - 16),
    ...(below
      ? { top: anchor.y + anchor.height + 4 }
      : { bottom: anchor.viewportHeight - anchor.y - headroom }),
    ...(onRight
      ? { right: Math.max(8, anchor.viewportWidth - anchor.x - anchor.width + 8) }
      : { left: Math.max(8, anchor.x + 8) }),
  };
  const label = bubble.kind === "needs-you" ? "needs you" : "finished";
  // The tail points at the pet's middle, which sits half a sprite in from the bubble's near edge.
  const tailInset = Math.max(10, anchor.width / 2 - 8 - 4);
  return (
    <button
      aria-label={`${bubble.name} ${label}. Open thread`}
      className={cn(
        "group pointer-events-auto absolute flex items-center gap-1.5 rounded-xl border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-lg/10",
        "transition-[opacity,translate] duration-150 ease-out starting:translate-y-1 starting:opacity-0 motion-reduce:transition-none",
        "hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring",
      )}
      data-testid="p3-pet-bubble"
      onClick={() => {
        p3PetBubbles.dismiss(bubble);
        bubble.open();
      }}
      onFocus={restart}
      onPointerEnter={restart}
      style={style}
      type="button"
    >
      <span
        aria-hidden
        className={cn(
          "absolute size-2 rotate-45 bg-popover group-hover:bg-accent",
          below ? "-top-[5px] border-t border-l" : "-bottom-[5px] border-r border-b",
        )}
        style={onRight ? { right: tailInset } : { left: tailInset }}
      />
      <span
        aria-hidden
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          bubble.kind === "needs-you" ? "bg-warning" : "bg-success",
        )}
      />
      <span className="min-w-0 truncate font-medium">{bubble.name}</span>
      <span className="shrink-0 text-muted-foreground">{label}</span>
      {more > 0 ? (
        <span aria-hidden className="shrink-0 text-muted-foreground tabular-nums">
          +{more}
        </span>
      ) : null}
    </button>
  );
}
