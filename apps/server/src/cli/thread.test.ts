// @effect-diagnostics nodeBuiltinImport:off - fixtures exercise the CLI cache boundary.
// @effect-diagnostics preferSchemaOverJson:off - the HTTP seam asserts raw command bodies.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { ProviderInstanceId } from "@t3tools/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { dispatchThreadStart, resolveThreadCliModelSelection } from "./thread.ts";

const roots = new Set<string>();

function makeCache() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "p3-thread-cli-"));
  roots.add(root);
  NodeFS.writeFileSync(
    NodePath.join(root, "phi.json"),
    JSON.stringify({
      instanceId: "phi",
      driver: "phi",
      enabled: true,
      installed: true,
      models: [
        { slug: "default", capabilities: { optionDescriptors: [] } },
        {
          slug: "exowatt/fable",
          capabilities: {
            optionDescriptors: [
              {
                id: "thinkingLevel",
                options: [{ id: "medium" }, { id: "high" }, { id: "max" }],
              },
            ],
          },
        },
      ],
    }),
  );
  return root;
}

afterEach(() => {
  for (const root of roots) NodeFS.rmSync(root, { recursive: true, force: true });
  roots.clear();
});

describe("dispatchThreadStart", () => {
  const selection = {
    instanceId: ProviderInstanceId.make("phi"),
    model: "exowatt/fable",
    options: [{ id: "thinkingLevel", value: "high" }] as const,
  };

  it("dispatches create then first turn with model, effort, and adoption", async () => {
    const calls: Array<{ path: string; body?: Record<string, unknown> }> = [];
    const ids = ["thread-1", "create-1", "turn-1", "message-1"];
    const result = await dispatchThreadStart({
      origin: "http://p3.test",
      token: "test-token",
      projectId: "project-1",
      title: "Resume work",
      message: "continue",
      worktreePath: "/tmp/worktree",
      modelSelection: selection,
      adoptedPhiSession: "/tmp/session.jsonl",
      createdAt: "2026-09-04T00:00:00.000Z",
      randomId: () => ids.shift()!,
      request: async (_origin, _token, path, init) => {
        calls.push({
          path,
          ...(typeof init?.body === "string"
            ? { body: JSON.parse(init.body) as Record<string, unknown> }
            : {}),
        });
        if (path === "/api/orchestration/shell") {
          return {
            projects: [],
            threads: [{ id: "thread-1", session: { status: "running", lastError: null } }],
          };
        }
        return { sequence: calls.length };
      },
    });

    expect(calls.map((call) => call.body?.type ?? "shell")).toEqual([
      "thread.create",
      "thread.turn.start",
      "shell",
    ]);
    expect(calls[0]?.body).toMatchObject({
      threadId: "thread-1",
      modelSelection: selection,
      worktreePath: "/tmp/worktree",
    });
    expect(calls[1]?.body).toMatchObject({
      threadId: "thread-1",
      modelSelection: selection,
      adoptProviderSession: { driver: "phi", sessionPath: "/tmp/session.jsonl" },
    });
    expect(result.session?.status).toBe("running");
  });

  it("deletes the new thread when first-turn dispatch fails", async () => {
    const commands: string[] = [];
    const ids = ["thread-1", "create-1", "turn-1", "message-1", "delete-1"];
    await expect(
      dispatchThreadStart({
        origin: "http://p3.test",
        token: "test-token",
        projectId: "project-1",
        title: "Thread",
        message: "start",
        worktreePath: null,
        modelSelection: selection,
        adoptedPhiSession: null,
        createdAt: "2026-09-04T00:00:00.000Z",
        randomId: () => ids.shift()!,
        request: async (_origin, _token, _path, init) => {
          const command = JSON.parse(String(init?.body)) as { type: string };
          commands.push(command.type);
          if (command.type === "thread.turn.start") throw new Error("turn failed");
          return { sequence: commands.length };
        },
      }),
    ).rejects.toThrow("turn failed");

    expect(commands).toEqual(["thread.create", "thread.turn.start", "thread.delete"]);
  });
});

describe("resolveThreadCliModelSelection", () => {
  it("inherits the project default and overrides its thinking level", async () => {
    const selection = await resolveThreadCliModelSelection({
      cacheDir: makeCache(),
      project: {
        id: "project-1",
        title: "Project",
        workspaceRoot: "/tmp/project",
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("phi"),
          model: "exowatt/fable",
          options: [{ id: "thinkingLevel", value: "medium" }],
        },
      },
      thinkingLevel: "high",
    });

    expect(selection).toEqual({
      instanceId: "phi",
      model: "exowatt/fable",
      options: [{ id: "thinkingLevel", value: "high" }],
    });
  });

  it("requires explicit instance and model when the project has no default", async () => {
    await expect(
      resolveThreadCliModelSelection({
        cacheDir: makeCache(),
        project: {
          id: "project-1",
          title: "Project",
          workspaceRoot: "/tmp/project",
          defaultModelSelection: null,
        },
      }),
    ).rejects.toThrow("pass both --instance and --model");
  });

  it("rejects path-like provider instance ids before reading the cache", async () => {
    await expect(
      resolveThreadCliModelSelection({
        cacheDir: makeCache(),
        project: {
          id: "project-1",
          title: "Project",
          workspaceRoot: "/tmp/project",
          defaultModelSelection: null,
        },
        instanceId: "../../outside",
        model: "exowatt/fable",
      }),
    ).rejects.toThrow("Invalid provider instance id");
  });

  it("rejects a thinking level not advertised by the selected model", async () => {
    await expect(
      resolveThreadCliModelSelection({
        cacheDir: makeCache(),
        project: {
          id: "project-1",
          title: "Project",
          workspaceRoot: "/tmp/project",
          defaultModelSelection: null,
        },
        instanceId: "phi",
        model: "exowatt/fable",
        thinkingLevel: "xhigh",
      }),
    ).rejects.toThrow("does not support thinking level 'xhigh'");
  });
});
