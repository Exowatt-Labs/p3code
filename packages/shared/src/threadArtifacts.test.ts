import { ThreadId, TurnId, type ThreadArtifact } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  artifactRefFromCheckpointFile,
  artifactRefFromPullRequestLink,
  artifactRefFromTaskStarted,
  capThreadArtifacts,
  extractArtifactRefs,
  groupThreadArtifacts,
  mergeArtifactRefs,
  taskStartedActivityId,
} from "./threadArtifacts.ts";

const threadId = ThreadId.make("thread-1");

describe("extractArtifactRefs", () => {
  it("prefers adapter-emitted refs and dedupes them", () => {
    const refs = extractArtifactRefs({
      itemType: "file_change",
      data: { toolName: "Read", input: { file_path: "/repo/ignored.ts" } },
      refs: [
        { kind: "file-output", key: "src/a.ts", label: "a.ts", path: "src/a.ts" },
        { kind: "file-output", key: "src/a.ts", label: "a.ts", path: "src/a.ts" },
      ],
    });
    expect(refs).toEqual([
      { kind: "file-output", key: "src/a.ts", label: "a.ts", path: "src/a.ts" },
    ]);
  });

  describe("claude", () => {
    it("maps Write/Edit to file-output and Read to file-read", () => {
      expect(
        extractArtifactRefs({
          itemType: "file_change",
          data: {
            toolName: "Edit",
            input: { file_path: "/repo/src/index.ts", old_string: "a", new_string: "b" },
          },
        }),
      ).toEqual([
        {
          kind: "file-output",
          key: "/repo/src/index.ts",
          label: "index.ts",
          path: "/repo/src/index.ts",
        },
      ]);
      expect(
        extractArtifactRefs({
          itemType: "dynamic_tool_call",
          data: { toolName: "Read", input: { file_path: "./docs/readme.md" } },
        }),
      ).toEqual([
        { kind: "file-read", key: "docs/readme.md", label: "readme.md", path: "docs/readme.md" },
      ]);
    });

    it("maps WebFetch to url-fetch and WebSearch to web-search", () => {
      expect(
        extractArtifactRefs({
          itemType: "web_search",
          data: {
            toolName: "WebFetch",
            input: { url: "https://effect.website/docs/", prompt: "x" },
          },
        }),
      ).toEqual([
        {
          kind: "url-fetch",
          key: "https://effect.website/docs/",
          label: "effect.website/docs/",
          url: "https://effect.website/docs/",
        },
      ]);
      expect(
        extractArtifactRefs({
          itemType: "web_search",
          data: { toolName: "WebSearch", input: { query: "Effect SqlSchema findAll" } },
        }),
      ).toEqual([
        {
          kind: "web-search",
          key: "search:effect sqlschema findall",
          label: "Effect SqlSchema findAll",
          detail: "Effect SqlSchema findAll",
        },
      ]);
    });

    it("splits mcp__server__tool into server and tool, and preview_open into a preview", () => {
      expect(
        extractArtifactRefs({
          itemType: "mcp_tool_call",
          data: {
            toolName: "mcp__super-charles-mini__get_note",
            input: { path: "topics/x.md" },
            result: { type: "tool_result", content: "..." },
          },
        }),
      ).toEqual([
        {
          kind: "mcp-tool",
          key: "super-charles-mini/get_note",
          label: "super-charles-mini · get_note",
          server: "super-charles-mini",
          detail: "get_note",
        },
      ]);
      expect(
        extractArtifactRefs({
          itemType: "mcp_tool_call",
          data: {
            toolName: "mcp__t3-code__preview_open",
            input: { url: "http://localhost:5173/settings" },
          },
        }),
      ).toEqual([
        {
          kind: "preview",
          key: "http://localhost:5173/settings",
          label: "localhost:5173/settings",
          url: "http://localhost:5173/settings",
        },
      ]);
      expect(
        extractArtifactRefs({
          itemType: "mcp_tool_call",
          data: { toolName: "mcp__t3-code__preview_click", input: { ref: "e12" } },
        }),
      ).toEqual([]);
    });

    it("maps Task to a subagent only once the agent id is resolved, and Skill to a skill", () => {
      expect(
        extractArtifactRefs({
          itemType: "collab_agent_tool_call",
          toolCallId: "toolu_01",
          data: {
            toolName: "Task",
            input: { description: "Audit auth", subagent_type: "Explore" },
          },
        }),
      ).toEqual([]);
      expect(
        extractArtifactRefs({
          itemType: "collab_agent_tool_call",
          toolCallId: "toolu_01",
          subagentId: "agent-7",
          data: {
            toolName: "Task",
            input: { description: "Audit auth", prompt: "...", subagent_type: "Explore" },
          },
        }),
      ).toEqual([{ kind: "subagent", key: "agent-7", label: "Audit auth", detail: "Explore" }]);
      expect(
        extractArtifactRefs({
          itemType: "dynamic_tool_call",
          data: { toolName: "Skill", input: { skill: "tldr-bullets" } },
        }),
      ).toEqual([
        { kind: "skill", key: "tldr-bullets", label: "tldr-bullets", detail: "tldr-bullets" },
      ]);
    });

    it("ignores workspace searches and shell commands", () => {
      expect(
        extractArtifactRefs({
          itemType: "dynamic_tool_call",
          data: { toolName: "Grep", input: { pattern: "foo", path: "/repo" } },
        }),
      ).toEqual([]);
      expect(
        extractArtifactRefs({
          itemType: "command_execution",
          data: { toolName: "Bash", input: { command: "ls src/" } },
        }),
      ).toEqual([]);
    });
  });

  describe("codex", () => {
    const envelope = (item: Record<string, unknown>) => ({
      completedAtMs: 1_778_000_000_000,
      threadId: "thread-1",
      turnId: "turn-1",
      item,
    });

    it("maps fileChange paths (skipping deletes), webSearch queries and mcpToolCall", () => {
      expect(
        extractArtifactRefs({
          itemType: "file_change",
          data: envelope({
            type: "fileChange",
            id: "fc_1",
            status: "completed",
            changes: [
              { path: "src/a.ts", kind: { type: "update" }, diff: "" },
              { path: "src/b.ts", kind: { type: "add" }, diff: "" },
              { path: "src/old.ts", kind: { type: "delete" }, diff: "" },
            ],
          }),
        }),
      ).toEqual([
        { kind: "file-output", key: "src/a.ts", label: "a.ts", path: "src/a.ts" },
        { kind: "file-output", key: "src/b.ts", label: "b.ts", path: "src/b.ts" },
      ]);
      expect(
        extractArtifactRefs({
          itemType: "web_search",
          data: envelope({ type: "webSearch", id: "ws_1", query: "codex app server v2 items" }),
        }),
      ).toEqual([
        {
          kind: "web-search",
          key: "search:codex app server v2 items",
          label: "codex app server v2 items",
          detail: "codex app server v2 items",
        },
      ]);
      expect(
        extractArtifactRefs({
          itemType: "web_search",
          data: envelope({
            type: "webSearch",
            id: "ws_2",
            query: "open page",
            action: { type: "openPage", url: "https://github.com/t3dotgg/t3code" },
          }),
        }),
      ).toEqual([
        {
          kind: "url-fetch",
          key: "https://github.com/t3dotgg/t3code",
          label: "github.com/t3dotgg/t3code",
          url: "https://github.com/t3dotgg/t3code",
        },
      ]);
      expect(
        extractArtifactRefs({
          itemType: "mcp_tool_call",
          data: envelope({
            type: "mcpToolCall",
            id: "mcp_1",
            server: "t3-code",
            tool: "preview_status",
            arguments: {},
            status: "completed",
            result: { content: [{ type: "text", text: "attached" }] },
          }),
        }),
      ).toEqual([]);
      expect(
        extractArtifactRefs({
          itemType: "mcp_tool_call",
          data: envelope({
            type: "mcpToolCall",
            id: "mcp_2",
            server: "linear",
            tool: "list_issues",
            arguments: { team: "ENG" },
            status: "completed",
          }),
        }),
      ).toEqual([
        {
          kind: "mcp-tool",
          key: "linear/list_issues",
          label: "linear · list_issues",
          server: "linear",
          detail: "list_issues",
        },
      ]);
    });

    it("leaves collab spawn and wait calls to the task.started path", () => {
      for (const tool of ["spawnAgent", "wait"]) {
        expect(
          extractArtifactRefs({
            itemType: "collab_agent_tool_call",
            data: envelope({
              type: "collabAgentToolCall",
              id: `collab_${tool}`,
              tool,
              prompt: "Review the diff for regressions",
              receiverThreadIds: ["child-thread-9"],
              senderThreadId: "thread-1",
              agentsStates: {},
              status: "completed",
            }),
          }),
        ).toEqual([]);
      }
    });

    it("emits file-read refs for shell reads Codex classified, leaving search and unknown alone", () => {
      expect(
        extractArtifactRefs({
          itemType: "command_execution",
          data: envelope({
            type: "commandExecution",
            id: "cmd_1",
            command:
              "cat /Users/collinrijock/.agents/skills/agent-reach/SKILL.md && rg -n foo src && printf x > /tmp/x.md",
            cwd: "/repo",
            status: "completed",
            commandActions: [
              {
                command: "cat /Users/collinrijock/.agents/skills/agent-reach/SKILL.md",
                name: "SKILL.md",
                path: "/Users/collinrijock/.agents/skills/agent-reach/SKILL.md",
                type: "read",
              },
              { command: "rg -n foo src", path: "src", query: "foo", type: "search" },
              { command: "ls src", path: "src", type: "listFiles" },
              { command: "printf x > /tmp/x.md", type: "unknown" },
            ],
          }),
        }),
      ).toEqual([
        {
          kind: "file-read",
          key: "/Users/collinrijock/.agents/skills/agent-reach/SKILL.md",
          label: "SKILL.md",
          path: "/Users/collinrijock/.agents/skills/agent-reach/SKILL.md",
        },
      ]);
    });
  });

  describe("opencode", () => {
    it("reads paths and urls from the tool part state input", () => {
      expect(
        extractArtifactRefs({
          itemType: "file_change",
          data: {
            tool: "edit",
            state: {
              status: "completed",
              input: { filePath: "/repo/src/app.ts", oldString: "a", newString: "b" },
              output: "ok",
              title: "Edit app.ts",
              metadata: {},
              time: { start: 1, end: 2 },
            },
            input: { filePath: "/repo/src/app.ts" },
          },
        }),
      ).toEqual([
        { kind: "file-output", key: "/repo/src/app.ts", label: "app.ts", path: "/repo/src/app.ts" },
      ]);
      expect(
        extractArtifactRefs({
          itemType: "web_search",
          data: {
            tool: "webfetch",
            state: {
              status: "completed",
              input: { url: "https://opencode.ai/docs" },
              output: "…",
              title: "fetch",
              metadata: {},
              time: { start: 1, end: 2 },
            },
          },
        }),
      ).toEqual([
        {
          kind: "url-fetch",
          key: "https://opencode.ai/docs",
          label: "opencode.ai/docs",
          url: "https://opencode.ai/docs",
        },
      ]);
      expect(
        extractArtifactRefs({
          itemType: "mcp_tool_call",
          data: {
            tool: "mcp__github__get_pull_request",
            state: {
              status: "completed",
              input: { owner: "x", repo: "y", number: 1 },
              output: "…",
              title: "",
              metadata: {},
              time: { start: 1, end: 2 },
            },
          },
        }),
      ).toEqual([
        {
          kind: "mcp-tool",
          key: "github/get_pull_request",
          label: "github · get_pull_request",
          server: "github",
          detail: "get_pull_request",
        },
      ]);
    });
  });

  describe("acp (cursor / grok / antigravity)", () => {
    it("uses structured locations for edits and reads, rawInput.url for fetches", () => {
      expect(
        extractArtifactRefs({
          itemType: "file_change",
          data: {
            toolCallId: "tool-1",
            kind: "edit",
            rawInput: { path: "/repo/file.ts" },
            locations: [{ path: "/repo/file.ts" }, { path: "/repo/other.ts", line: 3 }],
          },
        }),
      ).toEqual([
        { kind: "file-output", key: "/repo/file.ts", label: "file.ts", path: "/repo/file.ts" },
        { kind: "file-output", key: "/repo/other.ts", label: "other.ts", path: "/repo/other.ts" },
      ]);
      expect(
        extractArtifactRefs({
          itemType: "dynamic_tool_call",
          data: { toolCallId: "tool-2", kind: "read", locations: [{ path: "/repo/README.md" }] },
        }),
      ).toEqual([
        { kind: "file-read", key: "/repo/README.md", label: "README.md", path: "/repo/README.md" },
      ]);
      expect(
        extractArtifactRefs({
          itemType: "web_search",
          data: {
            toolCallId: "tool-3",
            kind: "fetch",
            rawInput: { url: "https://cursor.com/docs" },
          },
        }),
      ).toEqual([
        {
          kind: "url-fetch",
          key: "https://cursor.com/docs",
          label: "cursor.com/docs",
          url: "https://cursor.com/docs",
        },
      ]);
    });

    it("treats search as a web search only when the title says so", () => {
      expect(
        extractArtifactRefs({
          itemType: "web_search",
          title: "Grep",
          data: {
            toolCallId: "tool-4",
            kind: "search",
            rawInput: { pattern: "foo", path: "/repo" },
          },
        }),
      ).toEqual([]);
      expect(
        extractArtifactRefs({
          itemType: "web_search",
          title: "Web search",
          data: { toolCallId: "tool-5", kind: "search", rawInput: { query: "acp tool kinds" } },
        }),
      ).toEqual([
        {
          kind: "web-search",
          key: "search:acp tool kinds",
          label: "acp tool kinds",
          detail: "acp tool kinds",
        },
      ]);
    });

    it("recognizes mcp__server__tool titles", () => {
      expect(
        extractArtifactRefs({
          itemType: "mcp_tool_call",
          title: "mcp__notion__search",
          data: { toolCallId: "tool-6", kind: "other", rawInput: { query: "roadmap" } },
        }),
      ).toEqual([
        {
          kind: "mcp-tool",
          key: "notion/search",
          label: "notion · search",
          server: "notion",
          detail: "search",
        },
      ]);
    });
  });

  describe("phi", () => {
    it("reads args for write, read, apply_patch and subagent", () => {
      expect(
        extractArtifactRefs({
          itemType: "file_change",
          data: { toolName: "write", args: { path: "src/new.ts", content: "x" } },
        }),
      ).toEqual([{ kind: "file-output", key: "src/new.ts", label: "new.ts", path: "src/new.ts" }]);
      expect(
        extractArtifactRefs({
          itemType: "dynamic_tool_call",
          data: { toolName: "read", args: { path: "src/old.ts" }, result: { content: [] } },
        }),
      ).toEqual([{ kind: "file-read", key: "src/old.ts", label: "old.ts", path: "src/old.ts" }]);
      expect(
        extractArtifactRefs({
          itemType: "file_change",
          data: {
            toolName: "apply_patch",
            args: {
              patch:
                "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\n+y\n*** Add File: src/b.ts\n+z\n*** End Patch",
            },
          },
        }),
      ).toEqual([
        { kind: "file-output", key: "src/a.ts", label: "a.ts", path: "src/a.ts" },
        { kind: "file-output", key: "src/b.ts", label: "b.ts", path: "src/b.ts" },
      ]);
      // Phi spawns arrive as task.started activities; the tool item stays silent.
      expect(
        extractArtifactRefs({
          itemType: "dynamic_tool_call",
          toolCallId: "call-1",
          data: { toolName: "subagent", args: { task: "Audit the auth module", name: "auditor" } },
        }),
      ).toEqual([]);
    });
  });
});

describe("artifactRefFromTaskStarted", () => {
  it("maps a Codex agent spawn to a subagent keyed by agentPath", () => {
    const payload = {
      taskId: "01a0c57e-4649-79e1-90e9-b1da7414c318",
      icon: "gauge",
      detail: "read_package_one",
      agentKind: "agent",
      title: "read_package_one",
      role: "read_package_one",
      agentPath: "/root/read_package_one",
      timelineBypass: true,
    };
    expect(artifactRefFromTaskStarted(payload)).toEqual({
      kind: "subagent",
      key: "/root/read_package_one",
      label: "read_package_one",
      detail: "read_package_one",
    });
    expect(taskStartedActivityId(payload)).toBe("01a0c57e-4649-79e1-90e9-b1da7414c318");
  });

  it("keys a Claude Task spawn by task id and the spawning tool use, skipping background jobs", () => {
    const payload = {
      taskId: "ac3b4abc840aaf743",
      icon: "gauge",
      taskType: "local_agent",
      detail: "Inventory agent dispatch paths",
      agentKind: "agent",
      title: "Inventory agent dispatch paths",
      role: "Explore",
      model: "opus",
      toolUseId: "toolu_01FmNM9qVzdX2dyyjmsHeYSy",
    };
    expect(artifactRefFromTaskStarted(payload)).toEqual({
      kind: "subagent",
      key: "ac3b4abc840aaf743",
      label: "Inventory agent dispatch paths",
      detail: "Explore",
    });
    expect(taskStartedActivityId(payload)).toBe("toolu_01FmNM9qVzdX2dyyjmsHeYSy");
    expect(
      artifactRefFromTaskStarted({
        taskId: "bijeb7lvd",
        taskType: "local_bash",
        agentKind: "background",
        title: "SSH to mac-mini",
        toolUseId: "toolu_012",
      }),
    ).toBeUndefined();
  });
});

describe("mergeArtifactRefs", () => {
  const ref = { kind: "file-output" as const, key: "src/a.ts", label: "a.ts", path: "src/a.ts" };

  it("creates a row on first sight and counts distinct tool items", () => {
    const first = mergeArtifactRefs([], [ref], {
      threadId,
      seenAt: "2026-01-01T00:00:00.000Z",
      provenance: { turnId: TurnId.make("turn-1"), activityId: "call-1", harness: undefined },
    });
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ count: 1, pinned: false, origin: "agent", threadId });

    // The completed row of the same tool call must not double count.
    const sameItem = mergeArtifactRefs(first, [ref], {
      threadId,
      seenAt: "2026-01-01T00:00:01.000Z",
      provenance: { turnId: TurnId.make("turn-1"), activityId: "call-1" },
    });
    expect(sameItem[0]?.count).toBe(1);
    expect(sameItem[0]?.lastSeenAt).toBe("2026-01-01T00:00:01.000Z");

    const otherItem = mergeArtifactRefs(sameItem, [ref], {
      threadId,
      seenAt: "2026-01-01T00:00:02.000Z",
      provenance: { turnId: TurnId.make("turn-2"), activityId: "call-2" },
    });
    expect(otherItem[0]).toMatchObject({
      count: 2,
      firstSeenAt: "2026-01-01T00:00:00.000Z",
      lastSeenAt: "2026-01-01T00:00:02.000Z",
      first: { turnId: "turn-1", activityId: "call-1" },
      last: { turnId: "turn-2", activityId: "call-2" },
    });
  });

  it("returns the same array when nothing changes", () => {
    const existing: ThreadArtifact[] = [];
    expect(mergeArtifactRefs(existing, [], { threadId, seenAt: "2026-01-01T00:00:00.000Z" })).toBe(
      existing,
    );
  });
});

describe("capThreadArtifacts", () => {
  it("evicts unpinned file reads first and never pinned or user rows", () => {
    const row = (kind: ThreadArtifact["kind"], key: string, extra: Partial<ThreadArtifact> = {}) =>
      ({
        kind,
        key,
        label: key,
        threadId,
        origin: "agent",
        pinned: false,
        count: 1,
        firstSeenAt: "2026-01-01T00:00:00.000Z",
        lastSeenAt: `2026-01-01T00:00:0${key.length % 10}.000Z`,
        first: {},
        last: {},
        ...extra,
      }) satisfies ThreadArtifact;
    const artifacts = [
      row("file-read", "r1"),
      row("file-read", "r22", { pinned: true }),
      row("file-output", "o1"),
      row("web-search", "search:x", { origin: "user" }),
      row("file-read", "r333"),
      row("url-fetch", "https://a"),
    ];
    const capped = capThreadArtifacts(artifacts, 4);
    expect(capped.map((a) => a.key)).toEqual(["r22", "o1", "search:x", "https://a"]);
  });
});

describe("checkpoint and pull request refs", () => {
  it("maps changed files to outputs and skips deletions", () => {
    expect(
      artifactRefFromCheckpointFile({ path: "apps/web/src/App.tsx", kind: "modified" }),
    ).toEqual({
      kind: "file-output",
      key: "apps/web/src/App.tsx",
      label: "App.tsx",
      path: "apps/web/src/App.tsx",
    });
    expect(artifactRefFromCheckpointFile({ path: "gone.ts", kind: "deleted" })).toBeUndefined();
  });

  it("keys pull requests by host/repository#number", () => {
    const ref = artifactRefFromPullRequestLink({
      host: "GitHub.com",
      repository: "Exowatt-Labs/p3code",
      number: 175,
      url: "https://github.com/Exowatt-Labs/p3code/pull/175",
    });
    expect(ref).toEqual({
      kind: "pull-request",
      key: "github.com/exowatt-labs/p3code#175",
      label: "Exowatt-Labs/p3code#175",
      url: "https://github.com/Exowatt-Labs/p3code/pull/175",
    });
    expect(groupThreadArtifacts([]).outputs).toEqual([]);
  });
});
