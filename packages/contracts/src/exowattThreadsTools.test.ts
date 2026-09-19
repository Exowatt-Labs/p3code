import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  CommandCenterThreadState,
  CommandCenterToolError,
  CommandCenterToolName,
  EXOWATT_COMMAND_CENTER_ACTIVITY_KINDS,
  EXOWATT_COMMAND_CENTER_MCP_CAPABILITY,
  EXOWATT_THREADS_ACTIVITY_KINDS,
  EXOWATT_THREADS_MCP_CAPABILITY,
  ThreadsThreadListInput,
  ThreadsSummariesInput,
  ThreadsThreadState,
  ThreadsToolError,
  ThreadsToolName,
} from "./exowattThreadsTools.ts";

const decodeThreadListInput = Schema.decodeUnknownSync(ThreadsThreadListInput);
const decodeSummariesInput = Schema.decodeUnknownSync(ThreadsSummariesInput);

describe("Threads MCP contract compatibility", () => {
  it("validates sweep timestamps and summary selectors", () => {
    expect(() => decodeThreadListInput({ updatedAfter: "not-a-timestamp" })).toThrow();
    expect(decodeThreadListInput({ updatedAfter: "2026-09-03T08:00:00-04:00" }).updatedAfter).toBe(
      "2026-09-03T08:00:00-04:00",
    );

    // includeSettled is optional so existing callers keep the old behaviour.
    expect(decodeThreadListInput({}).includeSettled).toBeUndefined();
    expect(decodeThreadListInput({ includeSettled: false }).includeSettled).toBe(false);
    expect(() => decodeThreadListInput({ includeSettled: "no" })).toThrow();

    expect(() => decodeSummariesInput({ threadIds: [] })).toThrow();
    expect(() =>
      decodeSummariesInput({
        threadIds: Array.from({ length: 21 }, (_, index) => `thread-${index}`),
      }),
    ).toThrow();
    expect(() =>
      decodeSummariesInput({ threadId: "thread-one", threadIds: ["thread-two"] }),
    ).toThrow();
    expect(decodeSummariesInput({ threadIds: ["thread-one"] }).threadIds).toEqual(["thread-one"]);
  });

  it("keeps the old CommandCenter exports as aliases", () => {
    expect(CommandCenterThreadState).toBe(ThreadsThreadState);
    expect(CommandCenterToolName).toBe(ThreadsToolName);
    expect(CommandCenterToolError).toBe(ThreadsToolError);
    expect(new ThreadsToolError({ tool: "thread_list", threadId: null, detail: "test" })._tag).toBe(
      "CommandCenterToolError",
    );
    expect(EXOWATT_COMMAND_CENTER_MCP_CAPABILITY).toBe(EXOWATT_THREADS_MCP_CAPABILITY);
    expect(EXOWATT_COMMAND_CENTER_ACTIVITY_KINDS).toBe(EXOWATT_THREADS_ACTIVITY_KINDS);
  });
});
