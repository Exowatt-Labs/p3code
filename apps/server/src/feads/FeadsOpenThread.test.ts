import { describe, expect, it } from "@effect/vitest";
import {
  type ExowattFeadsIssue,
  ProjectId,
  ProviderInstanceId,
  type OrchestrationCommand,
  type OrchestrationProjectShell,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as FeadsBridge from "./FeadsBridge.ts";
import { feadsOpenedThreadComment, openBeadThread } from "./FeadsOpenThread.ts";

const PROJECT_ID = ProjectId.make("project-1");
const NOW = "2026-09-15T12:00:00.000Z";
const PROJECT_MODEL = { instanceId: ProviderInstanceId.make("phi"), model: "sol" };

const PROJECT: OrchestrationProjectShell = {
  id: PROJECT_ID,
  title: "p3code",
  workspaceRoot: "/workspace/p3code",
  defaultModelSelection: PROJECT_MODEL,
  scripts: [],
  createdAt: NOW,
  updatedAt: NOW,
};

const ISSUE: ExowattFeadsIssue = {
  id: "forca-oru",
  title: "Open a bead as a P3 thread",
  status: "open",
  issueType: "task",
  priority: 2,
  assignee: "tim-phi",
  labels: ["feads", "p3code"],
  boardId: "forca",
  boardName: "Forca",
  createdAt: NOW,
  updatedAt: NOW,
  closedAt: null,
  blockedBy: [],
};

interface HarnessOptions {
  readonly project?: OrchestrationProjectShell | null;
  readonly comment?: FeadsBridge.FeadsCommentOutcome;
}

const makeHarness = Effect.fn("makeFeadsOpenThreadHarness")(function* (
  options: HarnessOptions = {},
) {
  const commands = yield* Ref.make<ReadonlyArray<OrchestrationCommand>>([]);
  const comments = yield* Ref.make<ReadonlyArray<{ issueId: string; text: string }>>([]);
  const project = options.project === undefined ? PROJECT : options.project;

  const layer = Layer.mergeAll(
    Layer.mock(OrchestrationEngineService)({
      dispatch: (command) =>
        Ref.update(commands, (recorded) => [...recorded, command]).pipe(
          Effect.as({ sequence: 42 }),
        ),
    }),
    Layer.mock(ProjectionSnapshotQuery)({
      getProjectShellById: (projectId) =>
        Effect.succeed(
          project !== null && projectId === project.id ? Option.some(project) : Option.none(),
        ),
    }),
    Layer.mock(ServerSettingsService)({
      // The project's own model wins, so the server default is only a fallback.
      getSettings: Effect.succeed({ defaultModelSelection: null } as never),
    }),
    Layer.mock(FeadsBridge.FeadsBridge)({
      readBead: (issueId) =>
        Effect.succeed({
          issueId,
          baseUrl: "https://feads.apps.exowatt.com",
          issue: ISSUE,
          notification: null,
          detail: {
            description: "Beads filed by outside agents need a way into a coding thread.",
            comments: [{ author: "luna", text: "the REST route does not exist" }],
          },
        }),
      commentOnBead: (input) =>
        Ref.update(comments, (recorded) => [...recorded, input]).pipe(
          Effect.as(options.comment ?? { kind: "posted" }),
        ),
    }),
  );
  return { layer, commands, comments };
});

describe("openBeadThread", () => {
  it.effect("creates the thread and starts its first turn with the brief", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const result = yield* openBeadThread({ issueId: "forca-oru", projectId: PROJECT_ID }).pipe(
        Effect.provide(harness.layer),
      );
      expect(result.title).toBe("forca-oru Open a bead as a P3 thread");
      expect(result.commentPosted).toBe(true);
      expect(result.commentError).toBeNull();

      const commands = yield* Ref.get(harness.commands);
      expect(commands.map((command) => command.type)).toEqual([
        "thread.create",
        "thread.turn.start",
      ]);
      const [create, turn] = commands;
      expect(create).toMatchObject({
        threadId: result.threadId,
        projectId: PROJECT_ID,
        title: result.title,
        modelSelection: PROJECT_MODEL,
      });
      // The brief is the first user message, and it is built server-side.
      expect(turn).toMatchObject({ threadId: result.threadId });
      const text =
        turn?.type === "thread.turn.start" && turn.message !== undefined ? turn.message.text : "";
      expect(text).toContain("# forca-oru: Open a bead as a P3 thread");
      expect(text).toContain("**Bead:** task · priority 2 · open · assigned to tim-phi · Forca");
      expect(text).toContain("- **luna**: the REST route does not exist");
      expect(text).toContain("**Dashboard:** https://feads.apps.exowatt.com/#/issues?issue=");
      expect(text).toContain("keep its feads state honest");

      expect(yield* Ref.get(harness.comments)).toEqual([
        { issueId: "forca-oru", text: feadsOpenedThreadComment(result.title, result.threadId) },
      ]);
    }),
  );

  it.effect("still opens the thread when feads refuses the comment", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ comment: { kind: "failed", error: "not_identified" } });
      const result = yield* openBeadThread({ issueId: "forca-oru", projectId: PROJECT_ID }).pipe(
        Effect.provide(harness.layer),
      );
      expect(result.commentPosted).toBe(false);
      expect(result.commentError).toBe("not_identified");
      expect(yield* Ref.get(harness.commands)).toHaveLength(2);
    }),
  );

  it.effect("refuses an unknown project and a blank bead id without dispatching", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ project: null });
      const missingProject = yield* openBeadThread({
        issueId: "forca-oru",
        projectId: PROJECT_ID,
      }).pipe(Effect.provide(harness.layer), Effect.flip);
      expect(missingProject.reason).toBe("project_not_found");

      const blank = yield* openBeadThread({ issueId: "  ", projectId: PROJECT_ID }).pipe(
        Effect.provide(harness.layer),
        Effect.flip,
      );
      expect(blank.reason).toBe("no_issue_id");
      expect(yield* Ref.get(harness.commands)).toEqual([]);
    }),
  );
});
