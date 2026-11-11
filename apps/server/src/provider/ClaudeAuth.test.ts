import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderInstanceId } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";

import { makeClaudeAuth, parseClaudeLoginUrl } from "./ClaudeAuth.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const instanceId = ProviderInstanceId.make("claudeAgent");
const MANUAL_URL =
  "https://claude.com/cai/oauth/authorize?code=true&client_id=synthetic&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&state=synthetic";
// What `claude auth login` 2.1 prints with its browser launch switched off.
const LOGIN_OUTPUT = `Opening browser to sign in…\nIf the browser didn't open, visit: ${MANUAL_URL}\nPaste code here if prompted > `;

describe("parseClaudeLoginUrl", () => {
  it("reads the paste-a-code link", () => {
    assert.equal(parseClaudeLoginUrl(LOGIN_OUTPUT), new URL(MANUAL_URL).href);
  });

  it("ignores styling and waits for a whole https link", () => {
    assert.equal(
      parseClaudeLoginUrl(`\u001b[2mvisit:\u001b[0m ${MANUAL_URL}\n`),
      new URL(MANUAL_URL).href,
    );
    assert.isUndefined(parseClaudeLoginUrl("Opening browser to sign in…"));
    assert.isUndefined(parseClaudeLoginUrl("visit: http://localhost:4100/callback"));
  });
});

/** A `claude auth login` that prints the link, then exits with `exitCode` once it reads a code. */
const fakeLogin = (exitCode: number) =>
  Effect.gen(function* () {
    const spawned: Array<{ args: ReadonlyArray<string>; env: Record<string, unknown> }> = [];
    const written: Array<string> = [];
    const exit = yield* Deferred.make<number>();
    const spawner = ChildProcessSpawner.make((command) => {
      const standard = command as unknown as {
        readonly args: ReadonlyArray<string>;
        readonly options: { readonly env?: Record<string, unknown> };
      };
      spawned.push({ args: standard.args, env: standard.options.env ?? {} });
      return Effect.succeed(
        ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Deferred.await(exit).pipe(Effect.map(ChildProcessSpawner.ExitCode)),
          isRunning: Effect.succeed(true),
          kill: () => Deferred.succeed(exit, 143).pipe(Effect.asVoid),
          unref: Effect.succeed(Effect.void),
          stdin: Sink.forEach((chunk: Uint8Array) =>
            Effect.sync(() => written.push(decoder.decode(chunk))).pipe(
              Effect.andThen(Deferred.succeed(exit, exitCode)),
            ),
          ),
          stdout: Stream.make(encoder.encode(LOGIN_OUTPUT)),
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        }),
      );
    });
    return { spawner, spawned, written };
  });

const authLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

const makeController = (exitCode: number, verifyStatus: "authenticated" | "unauthenticated") =>
  Effect.gen(function* () {
    const fake = yield* fakeLogin(exitCode);
    let verified = 0;
    const controller = yield* makeClaudeAuth({
      instanceId,
      settings: { binaryPath: "claude", homePath: "/synthetic/claude-home" },
      environment: { PATH: "/usr/bin" },
      cwd: "/synthetic/state",
      verify: Effect.sync(() => {
        verified += 1;
        return {
          status: verifyStatus,
          message:
            verifyStatus === "authenticated"
              ? "Signed in to Claude."
              : "Sign in to Claude to use it in P3.",
          checkedAt: "2026-11-10T00:00:00.000Z",
        };
      }),
    }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, fake.spawner));
    return { controller, fake, verified: () => verified };
  });

describe("makeClaudeAuth", () => {
  it.effect("shows Claude's sign-in link, sends the pasted code and re-checks", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { controller, fake, verified } = yield* makeController(0, "authenticated");
        const waiting = yield* controller.start("owner");
        assert.equal(waiting.phase, "waiting");
        assert.equal(waiting.authorizationUrl, new URL(MANUAL_URL).href);
        assert.equal(waiting.interaction?.type, "credentials");
        assert.deepEqual(fake.spawned[0]?.args, ["auth", "login"]);
        // The link opens in the person's browser, never on the server's host.
        assert.equal(fake.spawned[0]?.env.BROWSER, "true");
        assert.equal(fake.spawned[0]?.env.CLAUDE_CONFIG_DIR, "/synthetic/claude-home");

        const done = yield* controller.respond!("owner", {
          instanceId,
          flowId: waiting.flowId!,
          interactionId: waiting.interaction!.id,
          response: { type: "credentials", values: { code: " abc#state \n" } },
        });
        assert.deepEqual(fake.written, ["abc#state\n"]);
        assert.equal(done.phase, "succeeded");
        assert.equal(verified(), 1);
      }),
    ).pipe(Effect.provide(authLayer)),
  );

  it.effect("fails a rejected code with a way forward", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { controller, verified } = yield* makeController(1, "authenticated");
        const waiting = yield* controller.start("owner");
        const done = yield* controller.respond!("owner", {
          instanceId,
          flowId: waiting.flowId!,
          interactionId: waiting.interaction!.id,
          response: { type: "credentials", values: { code: "wrong" } },
        });
        assert.equal(done.phase, "failed");
        assert.include(done.message ?? "", "Start sign-in again");
        assert.equal(verified(), 0);
      }),
    ).pipe(Effect.provide(authLayer)),
  );

  it.effect("reports a login that still fails the check", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { controller } = yield* makeController(0, "unauthenticated");
        const waiting = yield* controller.start("owner");
        const done = yield* controller.respond!("owner", {
          instanceId,
          flowId: waiting.flowId!,
          interactionId: waiting.interaction!.id,
          response: { type: "credentials", values: { code: "abc" } },
        });
        assert.equal(done.phase, "failed");
        assert.equal(done.message, "Sign in to Claude to use it in P3.");
      }),
    ).pipe(Effect.provide(authLayer)),
  );

  it.effect("cancels and hides the flow from other windows", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { controller } = yield* makeController(0, "authenticated");
        const waiting = yield* controller.start("owner");
        const other = yield* controller.start("someone-else").pipe(Effect.flip);
        assert.include(other.detail, "another window");
        const cancelled = yield* controller.cancel("owner", waiting.flowId!);
        assert.equal(cancelled.phase, "cancelled");
        assert.isNull(cancelled.authorizationUrl);
      }),
    ).pipe(Effect.provide(authLayer)),
  );
});
