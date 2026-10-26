import { describe, expect, it } from "vite-plus/test";

import { resolveThreadReferenceCopyTarget, threadReferenceMarkdown } from "./threadReference.ts";

describe("threadReferenceMarkdown", () => {
  it("escapes Markdown label syntax and encodes the thread id", () => {
    expect(threadReferenceMarkdown("Fix [links] \\now", "thread/1")).toBe(
      "[Fix \\[links\\] \\\\now](p3://thread/thread%2F1)",
    );
    expect(threadReferenceMarkdown("Review", "thread:project:abc:delegated-task:request)1")).toBe(
      "[Review](p3://thread/thread%3Aproject%3Aabc%3Adelegated-task%3Arequest%291)",
    );
  });
});

describe("resolveThreadReferenceCopyTarget", () => {
  it("always copies the canonical thread link", () => {
    expect(
      resolveThreadReferenceCopyTarget({
        threadId: "thread-1",
        threadTitle: "Fix ] links",
      }),
    ).toEqual({
      kind: "thread",
      value: "[Fix \\] links](p3://thread/thread-1)",
      clipboardTarget: "thread link",
      successTitle: "Thread link copied",
      failureTitle: "Failed to copy thread link",
    });
  });

  it("does not return null when the server thread title is unavailable", () => {
    expect(resolveThreadReferenceCopyTarget({ threadId: "thread-1" }).value).toBe(
      "[thread-1](p3://thread/thread-1)",
    );
  });
});
