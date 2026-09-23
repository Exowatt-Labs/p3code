import { ThreadId, TurnId, type ThreadArtifact } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildHubModel,
  compareHubArtifacts,
  hubArtifactHostname,
  hubArtifactsMarkdown,
  hubDisplayPath,
  hubFileGroupId,
  hubHomeDirFromRoot,
} from "./hubArtifacts";

const threadId = ThreadId.make("thread-A");
const turn1 = TurnId.make("turn-1");
const turn2 = TurnId.make("turn-2");

function artifact(overrides: Partial<ThreadArtifact> & Pick<ThreadArtifact, "kind" | "key">) {
  return {
    label: overrides.key,
    threadId,
    origin: "agent",
    pinned: false,
    count: 1,
    firstSeenAt: "2026-09-21T10:00:00.000Z",
    lastSeenAt: "2026-09-21T10:00:00.000Z",
    first: { turnId: turn1 },
    last: { turnId: turn1 },
    ...overrides,
  } as ThreadArtifact;
}

describe("hubFileGroupId", () => {
  it("buckets by extension", () => {
    expect(hubFileGroupId("src/app/main.tsx")).toBe("code");
    expect(hubFileGroupId("docs/plan.md")).toBe("documents");
    expect(hubFileGroupId("assets/logo.svg")).toBe("images");
    expect(hubFileGroupId("bin/run")).toBe("other");
  });

  it("treats extensionless build files as code and dotfiles as other", () => {
    expect(hubFileGroupId("Dockerfile")).toBe("code");
    expect(hubFileGroupId("services/api/Makefile")).toBe("code");
    expect(hubFileGroupId(".env")).toBe("other");
  });

  it("uses the basename, not a directory that looks like an extension", () => {
    expect(hubFileGroupId("my.project/notes")).toBe("other");
  });
});

describe("hubDisplayPath", () => {
  const roots = {
    worktreePath: "/Users/collin/Developer/p3code-hub",
    projectRoot: "/Users/collin/Developer/p3code",
  };

  it("shortens a path inside the thread's worktree to its workspace-relative tail", () => {
    expect(hubDisplayPath("/Users/collin/Developer/p3code-hub/apps/web/src/a.ts", roots)).toBe(
      "apps/web/src/a.ts",
    );
  });

  it("falls back to the project root when the path is not in the worktree", () => {
    expect(hubDisplayPath("/Users/collin/Developer/p3code/docs/plan.md", roots)).toBe(
      "docs/plan.md",
    );
  });

  it("falls back to ~ for anything else under the home directory", () => {
    expect(hubDisplayPath("/Users/collin/Downloads/report.pdf", roots)).toBe(
      "~/Downloads/report.pdf",
    );
  });

  it("leaves paths outside the workspace and home absolute", () => {
    expect(hubDisplayPath("/tmp/out.log", roots)).toBe("/tmp/out.log");
    expect(hubDisplayPath("/etc/hosts", roots)).toBe("/etc/hosts");
  });

  it("leaves an already-relative path alone", () => {
    expect(hubDisplayPath("apps/web/src/a.ts", roots)).toBe("apps/web/src/a.ts");
  });

  it("does not treat a sibling directory with a shared prefix as inside the root", () => {
    expect(hubDisplayPath("/Users/collin/Developer/p3code-hub-2/a.ts", roots)).toBe(
      "~/Developer/p3code-hub-2/a.ts",
    );
  });

  it("guesses the home directory from the path itself when no root is known", () => {
    expect(hubDisplayPath("/Users/collin/notes.md")).toBe("~/notes.md");
    expect(hubDisplayPath("/home/collin/notes.md")).toBe("~/notes.md");
    expect(hubDisplayPath("/tmp/notes.md")).toBe("/tmp/notes.md");
  });

  it("tolerates a trailing separator on a root", () => {
    expect(
      hubDisplayPath("/Users/collin/Developer/p3code-hub/a.ts", {
        worktreePath: "/Users/collin/Developer/p3code-hub/",
      }),
    ).toBe("a.ts");
  });
});

describe("hubHomeDirFromRoot", () => {
  it("reads the home directory out of a known root", () => {
    expect(hubHomeDirFromRoot("/Users/collin/Developer/x")).toBe("/Users/collin");
    expect(hubHomeDirFromRoot("/home/collin")).toBe("/home/collin");
    expect(hubHomeDirFromRoot("/srv/app")).toBeNull();
    expect(hubHomeDirFromRoot(null)).toBeNull();
  });
});

describe("hubArtifactHostname", () => {
  it("strips the www prefix and survives junk", () => {
    expect(hubArtifactHostname("https://www.example.com/a/b")).toBe("example.com");
    expect(hubArtifactHostname("not a url")).toBeNull();
    expect(hubArtifactHostname(undefined)).toBeNull();
  });
});

describe("compareHubArtifacts", () => {
  it("floats pinned items above newer unpinned ones", () => {
    const pinnedOld = artifact({
      kind: "file-output",
      key: "a",
      pinned: true,
      lastSeenAt: "2026-09-21T09:00:00.000Z",
    });
    const freshUnpinned = artifact({
      kind: "file-output",
      key: "b",
      lastSeenAt: "2026-09-21T12:00:00.000Z",
    });
    expect([freshUnpinned, pinnedOld].sort(compareHubArtifacts).map((it) => it.key)).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("buildHubModel", () => {
  const artifacts = [
    artifact({ kind: "file-output", key: "src/a.ts", path: "src/a.ts", label: "a.ts" }),
    artifact({ kind: "file-output", key: "docs/b.md", path: "docs/b.md", label: "b.md" }),
    artifact({ kind: "pull-request", key: "pr-1", label: "#1 Add hub", url: "https://x/pr/1" }),
    artifact({ kind: "preview", key: "prev", label: "Preview", url: "https://p.test/" }),
    artifact({ kind: "attachment", key: "att", label: "screenshot.png" }),
    artifact({ kind: "url-fetch", key: "u1", label: "Docs", url: "https://docs.test/a", count: 3 }),
    artifact({ kind: "web-search", key: "s1", label: "search", detail: "how to hub" }),
    artifact({
      kind: "mcp-tool",
      key: "m1",
      label: "p3/thread_list",
      server: "p3",
      detail: "thread_list",
      count: 2,
    }),
    artifact({
      kind: "mcp-tool",
      key: "m2",
      label: "p3/thread_detail",
      server: "p3",
      detail: "thread_detail",
    }),
    artifact({ kind: "mcp-tool", key: "m3", label: "gh/pr", server: "gh", detail: "pr" }),
    artifact({ kind: "skill", key: "sk1", label: "skill", detail: "code-review" }),
    artifact({ kind: "file-read", key: "src/c.ts", path: "src/c.ts", label: "c.ts" }),
    artifact({
      kind: "subagent",
      key: "sa1",
      label: "explorer",
      last: { turnId: turn2 },
      lastSeenAt: "2026-09-21T11:00:00.000Z",
    }),
  ];

  it("splits outputs from sources and groups files by kind", () => {
    const model = buildHubModel(artifacts, { turnFilter: "all", latestTurnId: turn2 });
    expect(model.outputs.total).toBe(4);
    // Subagents have their own Hub section and are not counted as sources.
    expect(model.sources.total).toBe(7);
    expect(model.outputs.files.map((group) => group.id)).toEqual(["documents"]);
    expect(model.outputs.pullRequests).toHaveLength(1);
    expect(model.total).toBe(11);
  });

  it("hides code outputs in every turn scope without hiding source reads", () => {
    const codeOutputs = ["src/main.tsx", "Dockerfile", "config.json", "script.py"].map((path) =>
      artifact({ kind: "file-output", key: path, label: path, pinned: true }),
    );
    for (const turnFilter of ["all", "current"] as const) {
      const empty = buildHubModel(codeOutputs, { turnFilter, latestTurnId: turn1 });
      expect(empty.outputs.files).toEqual([]);
      expect(empty.outputs.total).toBe(0);
      expect(empty.total).toBe(0);
      expect(empty.totalAllTurns).toBe(0);
      expect(hubArtifactsMarkdown(empty)).toContain("_No outputs or sources yet._");
    }
    const read = artifact({ kind: "file-read", key: "src/main.tsx", path: "src/main.tsx" });
    const model = buildHubModel([...codeOutputs, read], {
      turnFilter: "all",
      latestTurnId: turn1,
    });
    expect(model.sources.fileReads).toEqual([read]);
    expect(model.total).toBe(1);
  });

  it("groups mcp tools by server, most used first", () => {
    const model = buildHubModel(artifacts, { turnFilter: "all", latestTurnId: turn2 });
    expect(model.sources.mcpServers.map((group) => [group.server, group.count])).toEqual([
      ["p3", 3],
      ["gh", 1],
    ]);
    expect(model.sources.mcpServers[0]?.tools.map((tool) => tool.tool)).toEqual([
      "thread_list",
      "thread_detail",
    ]);
  });

  it("filters to the latest turn and still reports the unfiltered total", () => {
    const model = buildHubModel(artifacts, { turnFilter: "current", latestTurnId: turn2 });
    expect(model.total).toBe(0);
    expect(model.sources.subagents.map((it) => it.key)).toEqual(["sa1"]);
    expect(model.totalAllTurns).toBe(artifacts.length - 1);
  });

  it("keeps everything when there is no turn to filter against", () => {
    expect(buildHubModel(artifacts, { turnFilter: "current", latestTurnId: null }).total).toBe(11);
  });
});

describe("hubArtifactsMarkdown", () => {
  it("writes outputs and sources with counts and links", () => {
    const model = buildHubModel(
      [
        artifact({ kind: "file-output", key: "src/a.ts", path: "src/a.ts", label: "a.ts" }),
        artifact({ kind: "pull-request", key: "pr", label: "#1 Hub", url: "https://x/pr/1" }),
        artifact({
          kind: "url-fetch",
          key: "u",
          label: "Docs",
          url: "https://docs.test/a",
          count: 3,
        }),
        artifact({ kind: "mcp-tool", key: "m", label: "p3/x", server: "p3", detail: "x" }),
      ],
      { turnFilter: "all", latestTurnId: turn1 },
    );
    const markdown = hubArtifactsMarkdown(model, { threadTitle: "Thread hub" });
    expect(markdown).toContain("# Thread hub — outputs & sources");
    expect(markdown).not.toContain("src/a.ts");
    expect(markdown).toContain("- [#1 Hub](https://x/pr/1)");
    expect(markdown).toContain("- [Docs](https://docs.test/a) (×3)");
    expect(markdown).toContain("- **p3**: x");
    expect(markdown.endsWith("\n")).toBe(true);
  });

  it("says so when there is nothing to export", () => {
    const empty = buildHubModel([], { turnFilter: "all", latestTurnId: null });
    expect(hubArtifactsMarkdown(empty)).toContain("_No outputs or sources yet._");
  });

  it("marks a turn-scoped export", () => {
    const model = buildHubModel([], { turnFilter: "current", latestTurnId: turn1 });
    expect(hubArtifactsMarkdown(model, { turnFilter: "current" })).toContain("_Latest turn only._");
  });
});
