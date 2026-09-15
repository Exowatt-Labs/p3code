import { describe, expect, it } from "vite-plus/test";

import {
  buildExowattThreadRelationships,
  type ExowattThreadRelationshipThread,
} from "./exowattThreadRelationships.ts";

function thread(
  environmentId: string,
  id: string,
  projectId = "project-a",
  options: Partial<ExowattThreadRelationshipThread> = {},
): ExowattThreadRelationshipThread {
  return {
    environmentId,
    id,
    title: id,
    projectId,
    updatedAt: "2026-09-15T00:00:00.000Z",
    ...options,
  };
}

describe("buildExowattThreadRelationships", () => {
  it("returns no relationships for a hand-made thread", () => {
    const relationships = buildExowattThreadRelationships([thread("env-1", "handmade")]);

    expect(relationships.originOf("env-1", "handmade")).toBeNull();
    expect(relationships.createdBy("env-1", "handmade")).toEqual([]);
    expect(relationships.createdBy("env-1", "handmade")).toBe(
      relationships.createdBy("env-1", "handmade"),
    );
  });

  it("resolves a visible origin and reports the shared project", () => {
    const relationships = buildExowattThreadRelationships([
      thread("env-1", "steward", "project-a", { title: "Steward" }),
      thread("env-1", "worker", "project-a", {
        title: "Worker",
        origin: { threadId: "steward" },
      }),
    ]);

    expect(relationships.originOf("env-1", "worker")).toEqual({
      threadId: "steward",
      title: "Steward",
      projectId: "project-a",
      sameProject: true,
    });
    expect(relationships.originOf("env-1", "worker")).toBe(
      relationships.originOf("env-1", "worker"),
    );
  });

  it("keeps an id-only fallback when the origin is not visible", () => {
    const relationships = buildExowattThreadRelationships([
      thread("env-1", "worker", "project-a", { origin: { threadId: "archived-steward" } }),
    ]);

    expect(relationships.originOf("env-1", "worker")).toEqual({
      threadId: "archived-steward",
      title: null,
      projectId: null,
      sameProject: false,
    });
  });

  it("inverts several children in updated-at descending order", () => {
    const relationships = buildExowattThreadRelationships([
      thread("env-1", "steward"),
      thread("env-1", "older", "project-a", {
        origin: { threadId: "steward" },
        updatedAt: "2026-09-15T00:01:00.000Z",
      }),
      thread("env-1", "newer", "project-a", {
        origin: { threadId: "steward" },
        updatedAt: "2026-09-15T00:03:00.000Z",
      }),
      thread("env-1", "cross-project", "project-b", {
        origin: { threadId: "steward" },
        updatedAt: "2026-09-15T00:02:00.000Z",
      }),
    ]);

    expect(relationships.createdBy("env-1", "steward").map((item) => item.id)).toEqual([
      "newer",
      "cross-project",
      "older",
    ]);
    expect(relationships.originOf("env-1", "cross-project")?.sameProject).toBe(false);
  });

  it("supports a thread that is both a child and a steward", () => {
    const relationships = buildExowattThreadRelationships([
      thread("env-1", "root"),
      thread("env-1", "middle", "project-a", { origin: { threadId: "root" } }),
      thread("env-1", "leaf", "project-a", { origin: { threadId: "middle" } }),
    ]);

    expect(relationships.createdBy("env-1", "root").map((item) => item.id)).toEqual(["middle"]);
    expect(relationships.createdBy("env-1", "middle").map((item) => item.id)).toEqual(["leaf"]);
    expect(relationships.originOf("env-1", "middle")?.threadId).toBe("root");
  });

  it("does not cross-link identical thread IDs between environments", () => {
    const relationships = buildExowattThreadRelationships([
      thread("env-1", "steward", "project-a", { title: "Environment one" }),
      thread("env-1", "worker", "project-a", { origin: { threadId: "steward" } }),
      thread("env-2", "steward", "project-b", { title: "Environment two" }),
      thread("env-2", "worker", "project-b", { origin: { threadId: "steward" } }),
    ]);

    expect(relationships.originOf("env-1", "worker")).toMatchObject({
      title: "Environment one",
      projectId: "project-a",
    });
    expect(relationships.originOf("env-2", "worker")).toMatchObject({
      title: "Environment two",
      projectId: "project-b",
    });
    expect(relationships.createdBy("env-1", "steward").map((item) => item.environmentId)).toEqual([
      "env-1",
    ]);
    expect(relationships.createdBy("env-2", "steward").map((item) => item.environmentId)).toEqual([
      "env-2",
    ]);
    expect(relationships.threadById("env-1", "steward")?.title).toBe("Environment one");
    expect(relationships.threadById("env-2", "steward")?.title).toBe("Environment two");
  });
});
