// @effect-diagnostics preferSchemaOverJson:off - fixtures write representative JSONL records.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { validatePhiSessionAdoption } from "./PhiSessionAdoption.ts";

const layer = NodeServices.layer;

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "p3-phi-adoption-" });
  const agentDir = path.join(root, "agent");
  const sessionsDir = path.join(agentDir, "sessions", "encoded-cwd");
  const cwd = path.join(root, "workspace");
  yield* fs.makeDirectory(sessionsDir, { recursive: true });
  yield* fs.makeDirectory(cwd, { recursive: true });
  return { fs, path, root, agentDir, sessionsDir, cwd };
});

describe("validatePhiSessionAdoption", () => {
  it.effect("accepts an exact Phi JSONL transcript whose cwd matches", () =>
    Effect.gen(function* () {
      const { fs, path, agentDir, sessionsDir, cwd } = yield* fixture;
      const sessionPath = path.join(sessionsDir, "session.jsonl");
      yield* fs.writeFileString(
        sessionPath,
        `${JSON.stringify({ type: "session", cwd })}\n${JSON.stringify({ type: "message" })}\n`,
      );

      const result = yield* validatePhiSessionAdoption({
        sessionPath,
        effectiveCwd: cwd,
        agentDir,
      });

      expect(result).toEqual({ schemaVersion: 1, sessionPath: yield* fs.realPath(sessionPath) });
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("rejects a transcript for another working directory", () =>
    Effect.gen(function* () {
      const { fs, path, agentDir, sessionsDir, cwd } = yield* fixture;
      const sessionPath = path.join(sessionsDir, "wrong-cwd.jsonl");
      yield* fs.writeFileString(
        sessionPath,
        `${JSON.stringify({ type: "session", cwd: path.join(cwd, "other") })}\n`,
      );

      const error = yield* Effect.flip(
        validatePhiSessionAdoption({ sessionPath, effectiveCwd: cwd, agentDir }),
      );

      expect(error.message).toContain("not thread workspace");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("rejects files outside the Phi sessions directory, including symlink escapes", () =>
    Effect.gen(function* () {
      const { fs, path, root, agentDir, sessionsDir, cwd } = yield* fixture;
      const outside = path.join(root, "outside.jsonl");
      yield* fs.writeFileString(outside, `${JSON.stringify({ type: "session", cwd })}\n`);
      const link = path.join(sessionsDir, "escaped.jsonl");
      yield* fs.symlink(outside, link);

      const outsideError = yield* Effect.flip(
        validatePhiSessionAdoption({ sessionPath: outside, effectiveCwd: cwd, agentDir }),
      );
      const linkError = yield* Effect.flip(
        validatePhiSessionAdoption({ sessionPath: link, effectiveCwd: cwd, agentDir }),
      );

      expect(outsideError.message).toContain("inside the configured Phi sessions directory");
      expect(linkError.message).toContain("inside the configured Phi sessions directory");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("rejects malformed JSON before the session header", () =>
    Effect.gen(function* () {
      const { fs, path, agentDir, sessionsDir, cwd } = yield* fixture;
      const sessionPath = path.join(sessionsDir, "malformed.jsonl");
      yield* fs.writeFileString(sessionPath, "not json\n");

      const error = yield* Effect.flip(
        validatePhiSessionAdoption({ sessionPath, effectiveCwd: cwd, agentDir }),
      );

      expect(error.message).toContain("invalid JSON");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
