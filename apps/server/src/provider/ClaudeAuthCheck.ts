import type { ClaudeSettings, ProviderAuthVerification } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess } from "effect/process";
import {
  isCommandMissingCause,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";
import { resolveSpawnCommand } from "@t3tools/shared/shell";

import {
  type ClaudeAuthFailureKind,
  claudeAuthFailureKind,
  hasClaudeManagedMcpConfig,
  makeClaudeEnvironment,
} from "./Drivers/ClaudeHome.ts";

/**
 * Claude's status probe only initializes the CLI, which reads an expired OAuth login as signed in.
 * This check sends one tiny prompt, so it fails the same way a turn would.
 */
export const CLAUDE_AUTH_CHECK_TIMEOUT_MS = 30_000;
const CLAUDE_AUTH_CHECK_PROMPT = "Reply with OK";
const NO_SESSION_PERSISTENCE = "--no-session-persistence";
// Claude Code before 2.0.63 exits with this on stderr; those runs retry without the flag.
const NO_SESSION_PERSISTENCE_REJECTED = `error: unknown option '${NO_SESSION_PERSISTENCE}'`;

export type ClaudeAuthCheckStatus = ProviderAuthVerification["status"];

export interface ClaudeAuthCheckResult {
  readonly status: ClaudeAuthCheckStatus;
  readonly message: string;
  readonly checkedAt: string;
}

const SIGNED_IN_MESSAGE = "Signed in to Claude.";

const SIGNED_OUT_MESSAGES: Record<ClaudeAuthFailureKind, string> = {
  expired: "Your Claude session has expired. Sign in again to use Claude in P3.",
  signedOut: "Sign in to Claude to use it in P3.",
  invalidApiKey: "Claude rejected its API key. Check this provider's credentials in Settings.",
};

const ClaudeResult = Schema.Struct({
  type: Schema.Literal("result"),
  is_error: Schema.optionalKey(Schema.Boolean),
  result: Schema.optionalKey(Schema.String),
  errors: Schema.optionalKey(Schema.Array(Schema.String)),
  api_error_status: Schema.optionalKey(Schema.NullOr(Schema.Number)),
});
const isClaudeResult = Schema.is(ClaudeResult);
const decodeJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const firstLine = (text: string, max = 160) => {
  const line = text.trim().split(/\r?\n/u)[0]?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** What a finished `claude -p --output-format json` run says about the sign-in. */
export function classifyClaudeAuthCheck(output: {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}): Omit<ClaudeAuthCheckResult, "checkedAt"> {
  const parsed = Option.getOrUndefined(decodeJsonOption(output.stdout.trim()));
  const messages: ReadonlyArray<unknown> = Array.isArray(parsed) ? parsed : [parsed];
  const result = messages.findLast(isClaudeResult);
  if (result !== undefined) {
    if (result.is_error !== true) return { status: "authenticated", message: SIGNED_IN_MESSAGE };
    // Refused for access or rate, which only a signed-in account gets.
    if (result.api_error_status === 403 || result.api_error_status === 429) {
      return { status: "authenticated", message: SIGNED_IN_MESSAGE };
    }
    const text = result.result ?? result.errors?.join("\n") ?? "";
    const kind = claudeAuthFailureKind(text);
    if (kind !== undefined)
      return { status: "unauthenticated", message: SIGNED_OUT_MESSAGES[kind] };
    return {
      status: "unknown",
      message: text.trim()
        ? `Claude answered with an error: ${firstLine(text)}`
        : "Claude answered with an error, so P3 could not confirm your sign-in.",
    };
  }
  const kind = claudeAuthFailureKind(`${output.stdout}\n${output.stderr}`);
  if (kind !== undefined) return { status: "unauthenticated", message: SIGNED_OUT_MESSAGES[kind] };
  return {
    status: "unknown",
    message:
      output.exitCode === 0
        ? "Claude answered in a way P3 did not recognize. Update Claude Code and try again."
        : `Claude exited with code ${output.exitCode} before answering.`,
  };
}

export const runClaudeAuthCheck = Effect.fn("ClaudeAuthCheck.run")(function* (input: {
  readonly settings: Pick<ClaudeSettings, "binaryPath" | "homePath">;
  readonly environment?: NodeJS.ProcessEnv;
  readonly cwd?: string;
}) {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const binaryPath = input.settings.binaryPath || "claude";
  const environment = {
    ...(yield* makeClaudeEnvironment(input.settings, input.environment)),
    // claude.ai MCP servers are discovered outside --strict-mcp-config.
    ENABLE_CLAUDEAI_MCP_SERVERS: "false",
    CLAUDE_CODE_AUTO_CONNECT_IDE: "0",
    CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: "1",
  };
  const managedMcpConfig = yield* hasClaudeManagedMcpConfig();
  const run = Effect.fn("ClaudeAuthCheck.spawn")(function* (noSessionPersistence: boolean) {
    const spawnCommand = yield* resolveSpawnCommand(
      binaryPath,
      [
        "-p",
        "--output-format",
        "json",
        "--model",
        "haiku",
        "--max-turns",
        "1",
        "--tools",
        "",
        "--disable-slash-commands",
        "--settings",
        '{"disableAllHooks":true}',
        ...(noSessionPersistence ? [NO_SESSION_PERSISTENCE] : []),
        // managed-mcp.json already isolates servers and makes Claude reject this flag.
        ...(managedMcpConfig ? [] : ["--strict-mcp-config"]),
      ],
      { env: environment },
    );
    return yield* spawnAndCollect(
      binaryPath,
      ChildProcess.make(spawnCommand.command, spawnCommand.args, {
        env: environment,
        shell: spawnCommand.shell,
        ...(input.cwd ? { cwd: input.cwd } : {}),
        stdin: { stream: Stream.encodeText(Stream.make(CLAUDE_AUTH_CHECK_PROMPT)) },
        forceKillAfter: "1 second",
      }),
    );
  });
  const outcome = yield* run(true).pipe(
    Effect.filterOrElse(
      (result) => result.code === 0 || !result.stderr.includes(NO_SESSION_PERSISTENCE_REJECTED),
      () => run(false),
    ),
    Effect.timeoutOption(CLAUDE_AUTH_CHECK_TIMEOUT_MS),
    Effect.result,
  );
  if (Result.isFailure(outcome)) {
    yield* Effect.logWarning("Claude sign-in check could not run.", {
      errorTag: outcome.failure._tag,
    });
    return {
      status: "unknown",
      message: isCommandMissingCause(outcome.failure)
        ? "Claude Code (`claude`) was not found on this computer."
        : "Claude could not be started to check your sign-in.",
      checkedAt,
    } satisfies ClaudeAuthCheckResult;
  }
  if (Option.isNone(outcome.success)) {
    return {
      status: "unknown",
      message: `Claude did not answer within ${CLAUDE_AUTH_CHECK_TIMEOUT_MS / 1_000} seconds.`,
      checkedAt,
    } satisfies ClaudeAuthCheckResult;
  }
  const { stdout, stderr, code } = outcome.success.value;
  return {
    ...classifyClaudeAuthCheck({ stdout, stderr, exitCode: code }),
    checkedAt,
  } satisfies ClaudeAuthCheckResult;
});
