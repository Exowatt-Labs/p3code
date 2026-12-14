import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as PlatformError from "effect/PlatformError";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcessSpawner } from "effect/process";

import {
  CLAUDE_AUTH_CHECK_TIMEOUT_MS,
  classifyClaudeAuthCheck,
  runClaudeAuthCheck,
} from "./ClaudeAuthCheck.ts";

const encoder = new TextEncoder();

interface SpawnedCommand {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Record<string, unknown>;
  readonly prompt: string;
}

type FakeRun =
  | { readonly stdout?: string; readonly stderr?: string; readonly code: number }
  | "hang"
  | "missing";

/** A spawner that answers each spawn with the next scripted run and records what was run. */
const fakeSpawner = (runs: ReadonlyArray<FakeRun>, onSpawn?: Deferred.Deferred<void>) => {
  const spawned: Array<SpawnedCommand> = [];
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      const standard = command as unknown as {
        readonly command: string;
        readonly args: ReadonlyArray<string>;
        readonly options: {
          readonly env?: Record<string, unknown>;
          readonly stdin?: { readonly stream: Stream.Stream<Uint8Array> };
        };
      };
      const stdin = standard.options.stdin?.stream;
      const prompt = stdin
        ? yield* stdin.pipe(Stream.decodeText(), Stream.mkString, Effect.orDie)
        : "";
      spawned.push({
        command: standard.command,
        args: standard.args,
        env: standard.options.env ?? {},
        prompt,
      });
      if (onSpawn) yield* Deferred.succeed(onSpawn, undefined);
      const run = runs[spawned.length - 1] ?? { code: 0 };
      if (run === "missing") {
        return yield* PlatformError.systemError({
          _tag: "NotFound",
          module: "ChildProcess",
          method: "spawn",
          pathOrDescriptor: standard.command,
        });
      }
      const hang = run === "hang";
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: hang ? Effect.never : Effect.succeed(ChildProcessSpawner.ExitCode(run.code)),
        exitStatus: hang
          ? Effect.never
          : Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(run.code) }),
        isRunning: Effect.succeed(hang),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: hang ? Stream.never : Stream.make(encoder.encode(run.stdout ?? "")),
        stderr: hang ? Stream.never : Stream.make(encoder.encode(run.stderr ?? "")),
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  return { spawner, spawned };
};

const result = (fields: Record<string, unknown>) =>
  JSON.stringify({ type: "result", subtype: "success", num_turns: 1, ...fields });

const settings = { binaryPath: "/opt/claude/bin/claude", homePath: "" };

const check = (runs: ReadonlyArray<FakeRun>, homePath = "", onSpawn?: Deferred.Deferred<void>) => {
  const fake = fakeSpawner(runs, onSpawn);
  return runClaudeAuthCheck({
    settings: { ...settings, homePath },
    environment: { PATH: "/usr/bin" },
    cwd: "/synthetic/state",
  }).pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, fake.spawner),
    Effect.map((outcome) => ({ outcome, spawned: fake.spawned })),
  );
};

describe("runClaudeAuthCheck", () => {
  it.effect("reports a signed-in account when Claude answers the prompt", () =>
    Effect.gen(function* () {
      const { outcome, spawned } = yield* check([
        { code: 0, stdout: result({ is_error: false, result: "OK" }) },
      ]);
      assert.equal(outcome.status, "authenticated");
      assert.match(outcome.checkedAt, /^\d{4}-\d{2}-\d{2}T/u);
      assert.equal(spawned.length, 1);
      const [run] = spawned;
      assert.equal(run?.command, settings.binaryPath);
      assert.equal(run?.prompt, "Reply with OK");
      const args = run?.args ?? [];
      assert.includeMembers([...args], ["-p", "--no-session-persistence"]);
      assert.deepEqual(args.slice(args.indexOf("--model"), args.indexOf("--model") + 2), [
        "--model",
        "haiku",
      ]);
      assert.deepEqual(args.slice(args.indexOf("--max-turns"), args.indexOf("--max-turns") + 2), [
        "--max-turns",
        "1",
      ]);
      assert.deepEqual(
        args.slice(args.indexOf("--output-format"), args.indexOf("--output-format") + 2),
        ["--output-format", "json"],
      );
      // No tools: the check can never touch files or run commands.
      assert.deepEqual(args.slice(args.indexOf("--tools"), args.indexOf("--tools") + 2), [
        "--tools",
        "",
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("runs Claude with the instance's config directory", () =>
    Effect.gen(function* () {
      const { spawned } = yield* check(
        [{ code: 0, stdout: result({ is_error: false, result: "OK" }) }],
        "/synthetic/claude-work",
      );
      assert.equal(spawned[0]?.env.CLAUDE_CONFIG_DIR, "/synthetic/claude-work");
      assert.equal(spawned[0]?.env.PATH, "/usr/bin");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    {
      name: "an expired OAuth session",
      run: {
        code: 0,
        stdout: result({
          is_error: true,
          terminal_reason: "api_error",
          api_error_status: null,
          result: "Failed to authenticate: OAuth session expired and could not be refreshed",
        }),
      },
      message: "Your Claude session has expired. Sign in again to use Claude in P3.",
    },
    {
      name: "a computer that never signed in",
      run: {
        code: 1,
        stdout: result({ is_error: true, result: "Not logged in · Please run /login" }),
      },
      message: "Sign in to Claude to use it in P3.",
    },
    {
      name: "a rejected login",
      run: {
        code: 1,
        stdout: result({
          is_error: true,
          api_error_status: 401,
          result: "Failed to authenticate. API Error: 401 Invalid authentication credentials",
        }),
      },
      message: "Sign in to Claude to use it in P3.",
    },
    {
      name: "an invalid API key",
      run: {
        code: 1,
        stdout: result({ is_error: true, result: "Invalid API key · Fix external API key" }),
      },
      message: "Claude rejected its API key. Check this provider's credentials in Settings.",
    },
    {
      name: "a login error printed without JSON",
      run: { code: 1, stderr: "Error: authentication_failed" },
      message: "Sign in to Claude to use it in P3.",
    },
  ])("reports $name as signed out", ({ run, message }) =>
    Effect.gen(function* () {
      const { outcome } = yield* check([run]);
      assert.equal(outcome.status, "unauthenticated");
      assert.equal(outcome.message, message);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps a 403 (no access to the model) signed in", () =>
    Effect.gen(function* () {
      const { outcome } = yield* check([
        {
          code: 1,
          stdout: result({
            is_error: true,
            api_error_status: 403,
            result:
              "Failed to authenticate. API Error: 403 Your organization does not have access to this model.",
          }),
        },
      ]);
      assert.equal(outcome.status, "authenticated");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reports other errors as unknown with Claude's first line", () =>
    Effect.gen(function* () {
      const { outcome } = yield* check([
        {
          code: 1,
          stdout: result({ is_error: true, result: "API Error: 529 Overloaded\nsecond line" }),
        },
      ]);
      assert.equal(outcome.status, "unknown");
      assert.equal(outcome.message, "Claude answered with an error: API Error: 529 Overloaded");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reports a crash before any answer as unknown", () =>
    Effect.gen(function* () {
      const { outcome } = yield* check([{ code: 2, stderr: "Segmentation fault" }]);
      assert.equal(outcome.status, "unknown");
      assert.equal(outcome.message, "Claude exited with code 2 before answering.");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reports a missing CLI as unknown", () =>
    Effect.gen(function* () {
      const { outcome } = yield* check(["missing"]);
      assert.equal(outcome.status, "unknown");
      assert.equal(outcome.message, "Claude Code (`claude`) was not found on this computer.");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("gives up after the timeout", () =>
    Effect.gen(function* () {
      const spawned = yield* Deferred.make<void>();
      const fiber = yield* check(["hang"], "", spawned).pipe(Effect.forkChild);
      // The timeout is armed before Claude spawns; real filesystem work comes first.
      yield* Deferred.await(spawned);
      yield* TestClock.adjust(CLAUDE_AUTH_CHECK_TIMEOUT_MS + 1_000);
      const { outcome } = yield* Fiber.join(fiber);
      assert.equal(outcome.status, "unknown");
      assert.equal(outcome.message, "Claude did not answer within 30 seconds.");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("retries without --no-session-persistence on an old Claude Code", () =>
    Effect.gen(function* () {
      const { outcome, spawned } = yield* check([
        { code: 1, stderr: "error: unknown option '--no-session-persistence'" },
        { code: 0, stdout: result({ is_error: false, result: "OK" }) },
      ]);
      assert.equal(outcome.status, "authenticated");
      assert.equal(spawned.length, 2);
      assert.notInclude([...(spawned[1]?.args ?? [])], "--no-session-persistence");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("classifyClaudeAuthCheck", () => {
  it("reads the last result of a verbose JSON list", () => {
    const stdout = JSON.stringify([
      { type: "system", subtype: "init" },
      { type: "result", is_error: true, result: "Not logged in · Please run /login" },
    ]);
    assert.equal(
      classifyClaudeAuthCheck({ stdout, stderr: "", exitCode: 1 }).status,
      "unauthenticated",
    );
  });

  it("does not trust an exit code without a result", () => {
    assert.equal(
      classifyClaudeAuthCheck({ stdout: "hello", stderr: "", exitCode: 0 }).status,
      "unknown",
    );
  });
});
