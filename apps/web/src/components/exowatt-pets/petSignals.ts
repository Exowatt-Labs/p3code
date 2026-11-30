import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import type { SidebarThreadStatus } from "../Sidebar.logic";
import type { PetActivity } from "./vendor/core/animation";
import { resolvePetActivity, setPetActivity } from "./vendor/react/activityStore";

/**
 * P3's adapter from every thread the client knows to the one pet: the thread
 * notification coordinator reports statuses and events here, the pet reads the
 * activity store and the bubble queue.
 */

export interface P3PetThread {
  readonly threadId: ThreadId;
  readonly status: SidebarThreadStatus;
  /** Archived or snoozed: never moves the pet. */
  readonly quiet: boolean;
}

export interface P3PetTransient {
  readonly activity: "success" | "error";
  readonly until: number;
}

const NEEDS_YOU: ReadonlySet<SidebarThreadStatus> = new Set(["approval", "input", "request"]);
const WORKING: ReadonlySet<SidebarThreadStatus> = new Set(["working", "preparing"]);

export const isP3PetNeedsYouStatus = (status: SidebarThreadStatus) => NEEDS_YOU.has(status);

/** Needs you > error > working > success > idle, across all threads and recent events. */
export function resolveP3PetActivity(
  threads: Iterable<P3PetThread>,
  transients: Iterable<P3PetTransient>,
  now: number,
): PetActivity {
  const activities: PetActivity[] = [];
  for (const thread of threads) {
    if (thread.quiet) continue;
    if (NEEDS_YOU.has(thread.status)) activities.push("waiting-for-user");
    else if (WORKING.has(thread.status)) activities.push("working");
  }
  for (const transient of transients)
    if (transient.until > now) activities.push(transient.activity);
  return resolvePetActivity(activities);
}

export interface P3PetBubble {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly name: string;
  readonly kind: "needs-you" | "finished";
  readonly open: () => void;
}

const BUBBLE_QUEUE_LIMIT = 5;

export function createP3PetBubbleQueue(limit = BUBBLE_QUEUE_LIMIT) {
  let items: readonly P3PetBubble[] = [];
  const listeners = new Set<() => void>();
  const set = (next: readonly P3PetBubble[]) => {
    if (next.length === items.length && next.every((item, index) => item === items[index])) return;
    items = next;
    for (const listener of listeners) listener();
  };
  const sameThread = (a: P3PetBubble, b: Pick<P3PetBubble, "environmentId" | "threadId">) =>
    a.environmentId === b.environmentId && a.threadId === b.threadId;
  return {
    snapshot: () => items,
    /** One bubble per thread (the newest); needs-you before finished. */
    push(bubble: P3PetBubble) {
      const rest = items.filter((item) => !sameThread(item, bubble));
      const needs = rest.filter((item) => item.kind === "needs-you");
      const finished = rest.filter((item) => item.kind === "finished");
      const ordered =
        bubble.kind === "needs-you"
          ? [...needs, bubble, ...finished]
          : [...needs, ...finished, bubble];
      // Past the limit the oldest finished goes first, so completions never push out a needs-you.
      while (ordered.length > limit) {
        const index = ordered.findIndex((item) => item.kind === "finished");
        ordered.splice(index === -1 ? 0 : index, 1);
      }
      set(ordered);
    },
    dismiss(bubble: P3PetBubble) {
      set(items.filter((item) => item !== bubble));
    },
    drop(predicate: (bubble: P3PetBubble) => boolean) {
      set(items.filter((item) => !predicate(item)));
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const p3PetBubbles = createP3PetBubbleQueue();

/** Threads that still need you, newest last; outlives the bubble so a click on the pet opens one. */
const needsYou: P3PetBubble[] = [];
const sameThread = (a: P3PetBubble, environmentId: EnvironmentId, threadId: ThreadId) =>
  a.environmentId === environmentId && a.threadId === threadId;
const forgetNeedsYou = (predicate: (bubble: P3PetBubble) => boolean) => {
  for (let index = needsYou.length - 1; index >= 0; index--) {
    if (predicate(needsYou[index]!)) needsYou.splice(index, 1);
  }
};

/** Remembers a needs-you thread until it is answered or opened; finished ones are not kept. */
export function rememberP3PetNeedsYou(bubble: P3PetBubble) {
  if (bubble.kind !== "needs-you") return;
  forgetNeedsYou((item) => sameThread(item, bubble.environmentId, bubble.threadId));
  needsYou.push(bubble);
}

export function pushP3PetBubble(bubble: P3PetBubble) {
  rememberP3PetNeedsYou(bubble);
  p3PetBubbles.push(bubble);
}

/** The thread a click on the pet opens: the newest one still waiting on you. */
export const latestP3PetNeedsYou = (): P3PetBubble | undefined => needsYou.at(-1);

let petShown = false;
const shownListeners = new Set<() => void>();
export const isP3PetShown = () => petShown;
export function setP3PetShown(shown: boolean) {
  if (petShown === shown) return;
  petShown = shown;
  if (!shown) {
    threadsByEnvironment.clear();
    transients.clear();
    p3PetBubbles.drop(() => true);
    needsYou.length = 0;
    applyActivity();
  }
  for (const listener of shownListeners) listener();
}
export function subscribeP3PetShown(listener: () => void) {
  shownListeners.add(listener);
  return () => {
    shownListeners.delete(listener);
  };
}

const threadsByEnvironment = new Map<EnvironmentId, readonly P3PetThread[]>();
const transients = new Map<P3PetTransient["activity"], number>();
let expiryTimer: ReturnType<typeof setTimeout> | undefined;

const TRANSIENT_MS: Record<P3PetTransient["activity"], number> = { success: 2_000, error: 4_000 };

function applyActivity() {
  clearTimeout(expiryTimer);
  const now = Date.now();
  const live = [...transients].map(([activity, until]) => ({ activity, until }));
  setPetActivity(resolveP3PetActivity([...threadsByEnvironment.values()].flat(), live, now));
  const next = Math.min(...live.map(({ until }) => until).filter((until) => until > now));
  if (Number.isFinite(next)) expiryTimer = setTimeout(applyActivity, next - now);
}

/** Every visible thread of one environment; an empty list forgets the environment. */
export function reportP3PetThreads(environmentId: EnvironmentId, threads: readonly P3PetThread[]) {
  if (!petShown) return;
  if (threads.length === 0) threadsByEnvironment.delete(environmentId);
  else threadsByEnvironment.set(environmentId, threads);
  // A request answered elsewhere no longer needs a bubble.
  const needing = new Set(
    threads.filter((thread) => NEEDS_YOU.has(thread.status)).map((thread) => thread.threadId),
  );
  const answered = (bubble: P3PetBubble) =>
    bubble.kind === "needs-you" &&
    bubble.environmentId === environmentId &&
    !needing.has(bubble.threadId);
  p3PetBubbles.drop(answered);
  forgetNeedsYou(answered);
  applyActivity();
}

export function reportP3PetEvent(event: P3PetTransient["activity"]) {
  if (!petShown) return;
  transients.set(event, Date.now() + TRANSIENT_MS[event]);
  applyActivity();
}

/** The open thread never bubbles; opening one clears its bubbles. */
export function dropP3PetBubblesFor(environmentId: EnvironmentId, threadId: ThreadId) {
  const opened = (bubble: P3PetBubble) => sameThread(bubble, environmentId, threadId);
  p3PetBubbles.drop(opened);
  forgetNeedsYou(opened);
}
