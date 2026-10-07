export function threadReferenceMarkdown(title: string, threadId: string): string {
  const safeTitle = title.replaceAll("\\", "\\\\").replaceAll("[", "\\[").replaceAll("]", "\\]");
  // encodeURIComponent leaves ')' literal, which ends a Markdown link destination.
  const safeId = encodeURIComponent(threadId).replace(
    /[!'()*]/gu,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `[${safeTitle}](p3://thread/${safeId})`;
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
