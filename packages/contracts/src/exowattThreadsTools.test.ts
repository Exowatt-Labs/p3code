import { describe, expect, it } from "vite-plus/test";

import {
  CommandCenterThreadState,
  CommandCenterToolError,
  CommandCenterToolName,
  EXOWATT_COMMAND_CENTER_ACTIVITY_KINDS,
  EXOWATT_COMMAND_CENTER_MCP_CAPABILITY,
  EXOWATT_THREADS_ACTIVITY_KINDS,
  EXOWATT_THREADS_MCP_CAPABILITY,
  ThreadsThreadState,
  ThreadsToolError,
  ThreadsToolName,
} from "./exowattThreadsTools.ts";

describe("Threads MCP contract compatibility", () => {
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
