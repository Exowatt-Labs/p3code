export function threadReferenceMarkdown(title: string, threadId: string): string {
  const safeTitle = title.replaceAll("\\", "\\\\").replaceAll("[", "\\[").replaceAll("]", "\\]");
  return `[${safeTitle}](p3://thread/${encodeURIComponent(threadId)})`;
}

export interface ThreadReferenceCopyTarget {
  readonly kind: "pull-request" | "thread";
  readonly value: string;
  readonly clipboardTarget: string;
  readonly successTitle: string;
  readonly failureTitle: string;
}

export function resolveThreadReferenceCopyTarget(input: {
  readonly threadId: string;
  readonly threadTitle?: string | undefined;
}): ThreadReferenceCopyTarget {
  return {
    kind: "thread",
    value: threadReferenceMarkdown(input.threadTitle ?? input.threadId, input.threadId),
    clipboardTarget: "thread link",
    successTitle: "Thread link copied",
    failureTitle: "Failed to copy thread link",
  };
}
