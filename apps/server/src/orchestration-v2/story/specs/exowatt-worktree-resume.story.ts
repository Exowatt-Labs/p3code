// exowatt: P3's safe thread-worktree resume (ProviderTurnStartService). Before a provider starts,
// a clean detached worktree is reattached to its recorded branch only when HEAD is that branch's
// tip; anything else fails the run with an actionable message that never shows the path.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../../../config.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import { Story, Thread } from "../Story.ts";

const layerGit = GitVcsDriver.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "worktree-resume-story-git-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

/** A repo on `main` with a worktree for `feature/resume`, both at one commit. */
const makeWorktree = Effect.fn("WorktreeResumeStory.makeWorktree")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "worktree-resume-story-" });
  const repo = `${directory}/repo`;
  const worktreePath = `${directory}/worktree`;
  yield* fs.makeDirectory(repo);
  const run = (cwd: string, args: ReadonlyArray<string>) =>
    git
      .execute({ operation: "worktree-resume-story", cwd, args: [...args] })
      .pipe(Effect.map((result) => result.stdout.trim()));
  const commit = (cwd: string) =>
    run(cwd, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "commit",
      "--allow-empty",
      "-m",
      "work",
    ]);
  yield* run(repo, ["init", "-b", "main"]);
  yield* commit(repo);
  yield* run(repo, ["worktree", "add", "-b", "feature/resume", worktreePath]);
  return { directory, repo, worktreePath, run, commit };
});

const story = Story.make({ name: "worktree-resume" });

const failsWith = (
  threadId: ReturnType<typeof Thread.ref>,
  worktreePath: string,
  expected: ReadonlyArray<string>,
) =>
  Story.projection(threadId, (p) => {
    const error = p.turnItems.findLast((item) => item.type === "error");
    assert.equal(error?.title, "Provider worktree could not be resumed");
    const message = error?.type === "error" ? error.failure.message : "";
    for (const text of expected) assert.include(message, text);
    assert.notInclude(message, worktreePath);
  });

describe("Spec: exowatt safe worktree resume", () => {
  it.effect("reattaches a clean detached worktree to its recorded branch before the turn", () =>
    Effect.gen(function* () {
      const { worktreePath, run } = yield* makeWorktree();
      yield* run(worktreePath, ["checkout", "--detach"]);
      const t = Thread.ref("resume-reattach");
      yield* story(
        Story.when(Thread.create(t, { branch: "feature/resume", worktreePath })),
        Story.when(Thread.send(t, "Continue")),
        Story.turnStarts(t, "Continue"),
      );
      assert.equal(yield* run(worktreePath, ["branch", "--show-current"]), "feature/resume");
    }).pipe(Effect.scoped, Effect.provide(layerGit)),
  );

  it.effect("starts a Scratch thread in a non-Git folder with no recorded branch", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "worktree-resume-scratch-" });
      const t = Thread.ref("resume-scratch");
      yield* story(
        Story.when(Thread.create(t, { worktreePath: scratch })),
        Story.when(Thread.send(t, "Continue")),
        Story.turnStarts(t, "Continue"),
      );
    }).pipe(Effect.scoped, Effect.provide(layerGit)),
  );

  it.effect.each([
    {
      name: "a detached worktree without a recorded branch",
      branch: undefined,
      setup: ["checkout", "--detach"],
      expected: ["no recorded branch to restore"],
    },
    {
      name: "a worktree checked out on a different branch",
      branch: "feature/resume",
      setup: ["switch", "-c", "feature/manual-change"],
      expected: ['expects branch "feature/resume"', 'worktree is on "feature/manual-change"'],
    },
    {
      name: "a detached worktree whose recorded branch is gone",
      branch: "feature/missing",
      setup: ["checkout", "--detach"],
      expected: ['recorded branch "feature/missing" is not available locally'],
    },
  ])("fails without changing $name", ({ branch, setup, expected }) =>
    Effect.gen(function* () {
      const { worktreePath, run } = yield* makeWorktree();
      yield* run(worktreePath, setup);
      const head = yield* run(worktreePath, ["rev-parse", "HEAD"]);
      const t = Thread.ref(`resume-refused-${setup.at(-1)}-${branch ?? "none"}`);
      yield* story(
        Story.when(Thread.create(t, { ...(branch ? { branch } : {}), worktreePath })),
        Story.when(Thread.send(t, "Continue")),
        Story.runs(t, ["failed"]),
        failsWith(t, worktreePath, expected),
      );
      assert.equal(yield* run(worktreePath, ["rev-parse", "HEAD"]), head);
    }).pipe(Effect.scoped, Effect.provide(layerGit)),
  );

  it.effect("does not reattach a dirty detached worktree", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { worktreePath, run } = yield* makeWorktree();
      yield* run(worktreePath, ["checkout", "--detach"]);
      yield* fs.writeFileString(`${worktreePath}/dirty.txt`, "uncommitted");
      const t = Thread.ref("resume-dirty");
      yield* story(
        Story.when(Thread.create(t, { branch: "feature/resume", worktreePath })),
        Story.when(Thread.send(t, "Continue")),
        Story.runs(t, ["failed"]),
        failsWith(t, worktreePath, [
          'expects branch "feature/resume"',
          "detached with uncommitted changes",
        ]),
      );
      assert.equal(yield* run(worktreePath, ["branch", "--show-current"]), "");
    }).pipe(Effect.scoped, Effect.provide(layerGit)),
  );

  it.effect("does not reattach a detached HEAD that differs from its branch tip", () =>
    Effect.gen(function* () {
      const { worktreePath, run, commit } = yield* makeWorktree();
      yield* run(worktreePath, ["checkout", "--detach"]);
      yield* commit(worktreePath);
      const t = Thread.ref("resume-diverged");
      yield* story(
        Story.when(Thread.create(t, { branch: "feature/resume", worktreePath })),
        Story.when(Thread.send(t, "Continue")),
        Story.runs(t, ["failed"]),
        failsWith(t, worktreePath, ["detached HEAD is", "avoid losing detached work"]),
      );
      assert.equal(yield* run(worktreePath, ["branch", "--show-current"]), "");
    }).pipe(Effect.scoped, Effect.provide(layerGit)),
  );

  it.effect("does not launch when the branch cannot be reattached", () =>
    Effect.gen(function* () {
      const { repo, worktreePath, run } = yield* makeWorktree();
      // The recorded branch is checked out in the project folder, so Git refuses the switch.
      yield* run(worktreePath, ["checkout", "--detach"]);
      yield* run(repo, ["switch", "feature/resume"]);
      const t = Thread.ref("resume-occupied");
      yield* story(
        Story.when(Thread.create(t, { branch: "feature/resume", worktreePath })),
        Story.when(Thread.send(t, "Continue")),
        Story.runs(t, ["failed"]),
        failsWith(t, worktreePath, ["could not be safely reattached"]),
      );
    }).pipe(Effect.scoped, Effect.provide(layerGit)),
  );
});
