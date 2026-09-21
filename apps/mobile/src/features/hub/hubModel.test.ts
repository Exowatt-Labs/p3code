import { describe, expect, it } from "vite-plus/test";

import { ThreadId, TurnId, type ThreadArtifact, type ThreadArtifactKind } from "@t3tools/contracts";

import {
  buildHubModel,
  hubArtifactHostname,
  hubArtifactsMarkdown,
  hubFileGroupId,
} from "./hubModel";

const THREAD_ID = ThreadId.make("thread-1");

function artifact(
  kind: ThreadArtifactKind,
  key: string,
  overrides: Partial<ThreadArtifact> = {},
): ThreadArtifact {
  return {
    kind,
    key,
    label: key,
    threadId: THREAD_ID,
    origin: "agent",
    pinned: false,
    count: 1,
    firstSeenAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: "2026-01-01T00:00:00.000Z",
    first: {},
    last: {},
    ...overrides,
  };
}

describe("hubFileGroupId", () => {
  it("buckets by extension, basename, and dotfile shape", () => {
    expect(hubFileGroupId("src/app.tsx")).toBe("code");
    expect(hubFileGroupId("Dockerfile")).toBe("code");
    expect(hubFileGroupId("docs/readme.md")).toBe("documents");
    expect(hubFileGroupId("assets/logo.PNG")).toBe("images");
    // A leading dot is a dotfile, not an extension.
    expect(hubFileGroupId(".env")).toBe("other");
    expect(hubFileGroupId("bin/run")).toBe("other");
  });
});

describe("hubArtifactHostname", () => {
  it("strips www and returns null for anything unparseable", () => {
    expect(hubArtifactHostname("https://www.example.com/a/b?c=1")).toBe("example.com");
    expect(hubArtifactHostname("not a url")).toBeNull();
    expect(hubArtifactHostname(undefined)).toBeNull();
  });
});

describe("buildHubModel", () => {
  it("splits outputs from sources and groups files by type", () => {
    const model = buildHubModel(
      [
        artifact("file-output", "src/a.ts", { path: "src/a.ts" }),
        artifact("file-output", "docs/b.md", { path: "docs/b.md" }),
        artifact("pull-request", "pr-1", { url: "https://github.com/o/r/pull/1" }),
        artifact("preview", "preview-1", { url: "https://preview.test/app" }),
        artifact("attachment", "shot.png"),
        artifact("url-fetch", "https://example.com/doc", { url: "https://example.com/doc" }),
        artifact("web-search", "search-1", { detail: "how to ship" }),
        artifact("skill", "skill-1", { detail: "deploy-app" }),
        artifact("subagent", "agent-1"),
        artifact("file-read", "src/read.ts", { path: "src/read.ts" }),
      ],
      { turnFilter: "all", latestTurnId: null },
    );

    expect(model.outputs.files.map((group) => group.id)).toEqual(["code", "documents"]);
    expect(model.outputs.total).toBe(5);
    expect(model.sources.total).toBe(5);
    expect(model.total).toBe(10);
    expect(model.totalAllTurns).toBe(10);
  });

  it("floats pinned artifacts to the top of their group, then most recent", () => {
    const model = buildHubModel(
      [
        artifact("url-fetch", "newest", { lastSeenAt: "2026-01-03T00:00:00.000Z" }),
        artifact("url-fetch", "pinned", {
          pinned: true,
          lastSeenAt: "2026-01-01T00:00:00.000Z",
        }),
        artifact("url-fetch", "middle", { lastSeenAt: "2026-01-02T00:00:00.000Z" }),
      ],
      { turnFilter: "all", latestTurnId: null },
    );

    expect(model.sources.links.map((link) => link.key)).toEqual(["pinned", "newest", "middle"]);
  });

  it("groups MCP tools by server, most-used server first, pins ahead of counts", () => {
    const model = buildHubModel(
      [
        artifact("mcp-tool", "alpha/one", { server: "alpha", detail: "one", count: 2 }),
        artifact("mcp-tool", "alpha/two", { server: "alpha", detail: "two", count: 5 }),
        artifact("mcp-tool", "beta/three", { server: "beta", detail: "three", count: 9 }),
        artifact("mcp-tool", "gamma/four", {
          server: "gamma",
          detail: "four",
          count: 1,
          pinned: true,
        }),
      ],
      { turnFilter: "all", latestTurnId: null },
    );

    expect(model.sources.mcpServers.map((group) => group.server)).toEqual([
      "gamma",
      "beta",
      "alpha",
    ]);
    const alpha = model.sources.mcpServers.find((group) => group.server === "alpha");
    expect(alpha?.count).toBe(7);
    expect(alpha?.tools.map((tool) => tool.tool)).toEqual(["two", "one"]);
  });

  it("keeps only the latest turn under the current-turn filter", () => {
    const latest = TurnId.make("turn-2");
    const artifacts = [
      artifact("file-output", "old.ts", {
        path: "old.ts",
        last: { turnId: TurnId.make("turn-1") },
      }),
      artifact("file-output", "new.ts", { path: "new.ts", last: { turnId: latest } }),
    ];

    const current = buildHubModel(artifacts, { turnFilter: "current", latestTurnId: latest });
    expect(current.total).toBe(1);
    expect(current.totalAllTurns).toBe(2);
    expect(current.outputs.files[0]?.artifacts[0]?.key).toBe("new.ts");

    // Without a latest turn there is nothing to filter against.
    const unknownTurn = buildHubModel(artifacts, { turnFilter: "current", latestTurnId: null });
    expect(unknownTurn.total).toBe(2);
  });
});

describe("hubArtifactsMarkdown", () => {
  it("omits empty sections and links what it can", () => {
    const model = buildHubModel(
      [
        artifact("file-output", "src/a.ts", { path: "src/a.ts", count: 3 }),
        artifact("pull-request", "pr", {
          label: "Add hub",
          url: "https://github.com/o/r/pull/1",
        }),
        artifact("mcp-tool", "alpha/one", { server: "alpha", detail: "one", count: 2 }),
      ],
      { turnFilter: "all", latestTurnId: null },
    );

    const markdown = hubArtifactsMarkdown(model, { threadTitle: "Thread Hub" });
    expect(markdown).toContain("# Thread Hub — outputs & sources");
    expect(markdown).toContain("- `src/a.ts` (×3)");
    expect(markdown).toContain("- [Add hub](https://github.com/o/r/pull/1)");
    expect(markdown).toContain("- **alpha**: one (×2)");
    expect(markdown).not.toContain("### Previews");
    expect(markdown).not.toContain("### Skills");
  });

  it("says so when there is nothing, and flags the turn filter", () => {
    const model = buildHubModel([], { turnFilter: "current", latestTurnId: null });
    const markdown = hubArtifactsMarkdown(model, { turnFilter: "current" });
    expect(markdown).toContain("# Thread — outputs & sources");
    expect(markdown).toContain("_Latest turn only._");
    expect(markdown).toContain("_No outputs or sources yet._");
  });
});
