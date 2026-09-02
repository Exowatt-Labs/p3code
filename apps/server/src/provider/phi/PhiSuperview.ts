/**
 * Per-session listener for Phi's superview transport.
 *
 * Phi's subagents extension publishes live run state (`subagent_update`,
 * `subagent_end`, heartbeats) as JSONL over a Unix socket whose path it reads
 * from `PI_SUPERVIEW_SOCKET_PATH`; when nobody listens it spools to
 * `PI_SUPERVIEW_SPOOL_PATH` instead. P3 gives every Phi session its own socket
 * so the events need no session-id correlation and never collide with a
 * user-run superview dashboard on the default `~/.pi/agent/superview.sock`.
 */
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";

import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import { type PhiRpcRecord, splitPhiJsonlChunks } from "./PhiRpc.ts";

export class PhiSuperviewError extends Data.TaggedError("PhiSuperviewError")<{
  readonly detail: string;
  readonly cause?: unknown;
}> {
  override get message(): string {
    return `Phi superview listener failed: ${this.detail}`;
  }
}

export interface PhiSuperviewListener {
  readonly socketPath: string;
  readonly events: Queue.Queue<PhiRpcRecord>;
}

export interface PhiSuperviewListenerOptions {
  /** Short, filesystem-safe discriminator; the socket path must stay < 104 bytes on macOS. */
  readonly sessionKey: string;
}

export function phiSuperviewSocketName(sessionKey: string): string {
  const safeKey = sessionKey.replace(/[^A-Za-z0-9_-]+/g, "").slice(0, 24) || "session";
  return `p3-phi-sv-${safeKey}.sock`;
}

const decodeJsonLine = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown));

function parseLine(line: string): PhiRpcRecord | undefined {
  try {
    const parsed: unknown = decodeJsonLine(line);
    return Predicate.isObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export const makePhiSuperviewListener = Effect.fnUntraced(function* (
  options: PhiSuperviewListenerOptions,
) {
  const scope = yield* Effect.scope;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const socketPath = path.join(NodeOS.tmpdir(), phiSuperviewSocketName(options.sessionKey));
  const events = yield* Queue.unbounded<PhiRpcRecord>();
  const removeSocketFile = fileSystem.remove(socketPath, { force: true }).pipe(Effect.ignore);

  const server = NodeNet.createServer((socket) => {
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      const [lines, remainder] = splitPhiJsonlChunks(buffer, chunk);
      buffer = remainder;
      for (const line of lines) {
        const record = parseLine(line);
        if (record !== undefined) Queue.offerUnsafe(events, record);
      }
    });
    socket.on("close", () => {
      const trailing = buffer.trim().length > 0 ? parseLine(buffer) : undefined;
      buffer = "";
      if (trailing !== undefined) Queue.offerUnsafe(events, trailing);
    });
    socket.on("error", () => {
      // A publisher dropping mid-line is not a session failure; Phi reconnects.
    });
  });
  server.on("error", () => {
    // Post-listen errors (e.g. EMFILE) must not crash the server process.
  });

  yield* removeSocketFile;
  yield* Effect.callback<void, PhiSuperviewError>((resume) => {
    const onError = (error: Error) =>
      resume(Effect.fail(new PhiSuperviewError({ detail: error.message, cause: error })));
    server.once("error", onError);
    server.listen(socketPath, () => {
      server.off("error", onError);
      resume(Effect.void);
    });
  });

  yield* Scope.addFinalizer(
    scope,
    Effect.sync(() => {
      server.close();
    }).pipe(Effect.andThen(removeSocketFile), Effect.uninterruptible),
  );

  const listener: PhiSuperviewListener = { socketPath, events };
  return listener;
});
