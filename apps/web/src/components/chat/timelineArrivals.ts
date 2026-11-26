import { createContext, useLayoutEffect, useRef, useState } from "react";

import { motionDuration, motionEasing } from "../../lib/motion";

/**
 * Rows that join an open thread (a sent message, a reply, the "Worked for" row) rise and fade in
 * once. Rows already there when the thread opened, older turns loaded above, a batch that lands at
 * once (a thread loading), and rows a scroll brings back stay still.
 */
export interface TimelineArrivals {
  /** Whether the row just arrived; true at most once per row. */
  readonly take: (rowId: string) => boolean;
}

// A row mounts in the commit it arrives or soon after (the list lays out new rows a beat later).
const ARRIVAL_WINDOW_MS = 1000;
// More new rows than this in one commit is a load, not a conversation moving.
const MAX_ARRIVALS_PER_COMMIT = 3;

export const TimelineArrivalsContext = createContext<TimelineArrivals>({ take: () => false });

export function useTimelineArrivals(
  identity: string,
  rows: ReadonlyArray<{ readonly id: string }>,
): TimelineArrivals {
  const storeRef = useRef({
    identity: null as string | null,
    seen: new Set<string>(),
    arrivedAt: new Map<string, number>(),
  });
  const [arrivals] = useState<TimelineArrivals>(() => ({
    take: (rowId) => {
      const arrivedAt = storeRef.current.arrivedAt.get(rowId);
      storeRef.current.arrivedAt.delete(rowId);
      return arrivedAt !== undefined && performance.now() - arrivedAt < ARRIVAL_WINDOW_MS;
    },
  }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records which rows are new after each commit; rows read it from a microtask queued in their own layout effect, which runs after this one
  useLayoutEffect(() => {
    const store = storeRef.current;
    // A thread's first rows, whether there at open or loaded a moment later, are its history. So a
    // thread that opens empty takes its first message as history too: it appears without rising.
    if (store.identity !== identity || store.seen.size === 0) {
      store.identity = identity;
      store.seen = new Set(rows.map((row) => row.id));
      store.arrivedAt.clear();
      return;
    }
    const firstSeen = rows.findIndex((row) => store.seen.has(row.id));
    const fresh = rows.filter((row, index) => {
      if (store.seen.has(row.id)) return false;
      store.seen.add(row.id);
      // Older turns load above the first row the thread opened with.
      return firstSeen === -1 || index > firstSeen;
    });
    if (fresh.length > MAX_ARRIVALS_PER_COMMIT) return;
    const now = performance.now();
    for (const row of fresh) store.arrivedAt.set(row.id, now);
  }, [identity, rows]);
  return arrivals;
}

/**
 * Rises and fades `element` in if its row just arrived. Call from the row's layout effect and
 * return the cleanup, so a container that takes another row mid-rise drops the old one's motion.
 */
export function animateArrival(
  arrivals: TimelineArrivals,
  rowId: string,
  element: HTMLElement,
): () => void {
  let cancelled = false;
  let animation: Animation | null = null;
  // The microtask runs after the timeline's layout effect for this commit, and still before paint.
  queueMicrotask(() => {
    if (cancelled || !element.isConnected || !arrivals.take(rowId)) return;
    const duration = motionDuration("grow");
    if (duration === 0) return;
    animation = element.animate(
      [
        { opacity: 0, transform: "translateY(6px)" },
        { opacity: 1, transform: "none" },
      ],
      { duration, easing: motionEasing("ui") },
    );
  });
  return () => {
    cancelled = true;
    animation?.cancel();
  };
}
