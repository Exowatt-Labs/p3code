export interface ExowattThreadRelationshipOrigin {
  readonly threadId: string;
}

export interface ExowattThreadRelationshipThread {
  readonly environmentId: string;
  readonly id: string;
  readonly title: string;
  readonly projectId: string;
  readonly origin?: ExowattThreadRelationshipOrigin | null | undefined;
  readonly updatedAt?: string | null;
}

export interface ExowattThreadOriginSummary {
  readonly threadId: string;
  readonly title: string | null;
  readonly projectId: string | null;
  readonly sameProject: boolean;
}

export interface ExowattThreadRelationships<T extends ExowattThreadRelationshipThread> {
  /** Find the visible thread that created the given thread, if any. */
  readonly originOf: (environmentId: string, threadId: string) => ExowattThreadOriginSummary | null;
  /** Find visible threads created by the given thread, newest first. */
  readonly createdBy: (environmentId: string, threadId: string) => ReadonlyArray<T>;
  /** Resolve a visible thread for navigation without another list scan. */
  readonly threadById: (environmentId: string, threadId: string) => T | null;
}

const EMPTY_CHILDREN: ReadonlyArray<never> = Object.freeze([]);

function threadKey(environmentId: string, threadId: string): string {
  return `${environmentId}\u0000${threadId}`;
}

/**
 * Builds the two client-side views of the created-by edge from the visible
 * shell list. Origins can point to archived or remote threads; those still
 * produce an id-only origin summary.
 */
export function buildExowattThreadRelationships<T extends ExowattThreadRelationshipThread>(
  threads: ReadonlyArray<T>,
): ExowattThreadRelationships<T> {
  const threadsByKey = new Map<string, T>();
  const originSummariesByKey = new Map<string, ExowattThreadOriginSummary>();
  const childrenByOriginKey = new Map<string, T[]>();

  for (const thread of threads) {
    const key = threadKey(thread.environmentId, thread.id);
    threadsByKey.set(key, thread);
    const originThreadId = thread.origin?.threadId;
    if (originThreadId === undefined) continue;

    const originThread = threadsByKey.get(threadKey(thread.environmentId, originThreadId));
    originSummariesByKey.set(key, {
      threadId: originThreadId,
      title: originThread?.title ?? null,
      projectId: originThread?.projectId ?? null,
      sameProject: originThread !== undefined && originThread.projectId === thread.projectId,
    });
    const originKey = threadKey(thread.environmentId, originThreadId);
    const children = childrenByOriginKey.get(originKey);
    if (children === undefined) {
      childrenByOriginKey.set(originKey, [thread]);
    } else {
      children.push(thread);
    }
  }

  // Resolve origins after the full index is built so input order does not
  // affect whether an origin summary includes the visible origin's title.
  for (const thread of threads) {
    const originThreadId = thread.origin?.threadId;
    if (originThreadId === undefined) continue;
    const originThread = threadsByKey.get(threadKey(thread.environmentId, originThreadId));
    const summary = originSummariesByKey.get(threadKey(thread.environmentId, thread.id));
    if (summary === undefined) continue;
    originSummariesByKey.set(threadKey(thread.environmentId, thread.id), {
      ...summary,
      title: originThread?.title ?? null,
      projectId: originThread?.projectId ?? null,
      sameProject: originThread !== undefined && originThread.projectId === thread.projectId,
    });
  }

  const sortedChildrenByOriginKey = new Map<string, ReadonlyArray<T>>();
  for (const [originKey, children] of childrenByOriginKey) {
    sortedChildrenByOriginKey.set(
      originKey,
      children.length < 2
        ? children
        : [...children].sort((left, right) => {
            const leftTime = left.updatedAt ?? "";
            const rightTime = right.updatedAt ?? "";
            return rightTime.localeCompare(leftTime);
          }),
    );
  }

  return {
    originOf: (environmentId, threadId) =>
      originSummariesByKey.get(threadKey(environmentId, threadId)) ?? null,
    createdBy: (environmentId, threadId) =>
      sortedChildrenByOriginKey.get(threadKey(environmentId, threadId)) ?? EMPTY_CHILDREN,
    threadById: (environmentId, threadId) =>
      threadsByKey.get(threadKey(environmentId, threadId)) ?? null,
  };
}
