/**
 * Native stdio JSONL transport for Phi's RPC mode.
 *
 * This is intentionally provider-runtime agnostic so it can land before the
 * Orchestration V2 cutover. The future Phi adapter can use this transport
 * without routing Phi through ACP or changing Phi's native session ownership.
 */
import { HostProcessPlatform } from "@t3tools/shared/hostProcess";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";

export const PHI_NPM_PACKAGE = "@earendil-works/pi-coding-agent";
/**
 * exowatt: phi ships from the internal Forca registry, not npm. This feed is
 * the same one phi's own `/upgrade` reads; `latest.version` carries the full
 * `0.83.0-exo.N` prerelease so P3 can tell exo.26 from exo.29.
 */
export const PHI_VERSIONS_MANIFEST_URL = "https://forca.apps.exowatt.com/downloads/versions.json";
/**
 * exowatt: the only way to update a standalone (Forca) phi. The compiled
 * binary refuses `phi update --self` ("phi cannot self-update this
 * installation") and points here; the script is idempotent POSIX sh that
 * replaces ~/.local/share/phi and needs no TTY.
 */
export const PHI_INSTALLER_URL = "https://forca.apps.exowatt.com/downloads/phi-install.sh";
/** Parses `phi --version`, keeping the `-exo.N` prerelease npm-style parsers drop. */
export function parsePhiCliVersion(output: string): string | null {
  return output.match(/\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/)?.[1] ?? null;
}
export const DEFAULT_PHI_BINARY = "phi";
/**
 * Exowatt: the ONE place P3 states which Phi it needs. The provider probe
 * refuses anything older, so a bump here strands every install below it until
 * they upgrade — raise it only for a Phi change the RPC transport cannot live
 * without; anything optional gets a capability gate like the one below instead.
 * `exowatt/check-phi-floor.mjs` (PR Check) reads this literal by name and
 * fails when it is above what the Forca feed publishes — keep it a plain
 * string literal on this line.
 */
export const MINIMUM_PHI_VERSION = "0.83.0";
/**
 * First Exowatt build whose `set_model` honours `persist: false`. Older builds
 * accept the field and persist anyway, so P3 skips mid-thread `set_model` on
 * them and applies the model with the next message instead (PhiAdapter).
 */
export const MINIMUM_PHI_LIVE_MODEL_SYNC_VERSION = "0.83.0-exo.35";
/**
 * The Phi P3 keeps installs at: the newest capability gate above (a test pins
 * that). Below it the provider probe runs the Phi update command before
 * reporting (PhiProvider; PhiDriver defines the command). `exowatt/check-phi-floor.mjs` verifies the Forca feed publishes
 * it — keep it a plain string literal on this line.
 */
export const RECOMMENDED_PHI_VERSION = "0.83.0-exo.35";

/**
 * Semver ranks every prerelease below its release, so against a release floor
 * ("0.83.0") the prerelease is dropped: 0.83.0-exo.1 satisfies 0.83.0. A floor
 * that names a prerelease itself ("0.83.0-exo.35") compares in full.
 */
function meetsPhiVersionFloor(version: string, floor: string): boolean {
  const candidate = floor.includes("-") ? version : (version.split("-")[0] ?? version);
  return compareSemverVersions(candidate, floor) >= 0;
}

export function isSupportedPhiVersion(version: string): boolean {
  return meetsPhiVersionFloor(version, MINIMUM_PHI_VERSION);
}

export function supportsPhiLiveModelSync(version: string): boolean {
  return meetsPhiVersionFloor(version, MINIMUM_PHI_LIVE_MODEL_SYNC_VERSION);
}

export function isRecommendedPhiVersion(version: string): boolean {
  return meetsPhiVersionFloor(version, RECOMMENDED_PHI_VERSION);
}

export class PhiRpcError extends Schema.TaggedErrorClass<PhiRpcError>()("PhiRpcError", {
  operation: Schema.String,
  detail: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Phi RPC ${this.operation} failed${this.detail === undefined ? "" : `: ${this.detail}`}.`;
  }
}

export type PhiRpcRecord = Record<string, unknown>;

export function phiRecordField(input: unknown, key: string): unknown {
  return Predicate.isObject(input) ? input[key] : undefined;
}

export function phiRecordString(input: unknown, key: string): string | undefined {
  const value = phiRecordField(input, key);
  return Predicate.isString(value) ? value : undefined;
}

export function phiRecordNumber(input: unknown, key: string): number | undefined {
  const value = phiRecordField(input, key);
  return Predicate.isNumber(value) && Number.isFinite(value) ? value : undefined;
}

export function parsePhiModelSlug(slug: string): { provider: string; modelId: string } | null {
  const separator = slug.indexOf("/");
  if (separator <= 0 || separator === slug.length - 1) return null;
  return { provider: slug.slice(0, separator), modelId: slug.slice(separator + 1) };
}

export interface PhiRpcSpawnOptions {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string | undefined;
  readonly env: NodeJS.ProcessEnv;
}

export interface PhiRpcConnection {
  readonly send: (record: PhiRpcRecord) => Effect.Effect<void, PhiRpcError>;
  readonly request: (
    record: PhiRpcRecord,
    timeoutMs?: number,
  ) => Effect.Effect<unknown, PhiRpcError>;
  readonly events: Queue.Queue<PhiRpcRecord, PhiRpcError>;
  readonly exited: Effect.Effect<number, PhiRpcError>;
  readonly terminate: Effect.Effect<void>;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
/**
 * Phi acknowledges a prompt only after pre-prompt work, including automatic
 * context compaction, has finished. That LLM summarisation can take minutes;
 * process death is already reported through `transportDown`, so a short
 * timeout buys nothing for prompts (including steering prompts).
 */
export const PHI_PROMPT_ACK_TIMEOUT_MS = 10 * 60_000;
const TERMINATION_GRACE = Duration.seconds(1);
const PHI_ERROR_DETAIL_MAX_CHARS = 200;

export function phiRpcRequestTimeoutMs(record: PhiRpcRecord, timeoutMs?: number): number {
  return (
    timeoutMs ??
    (record["type"] === "prompt" ? PHI_PROMPT_ACK_TIMEOUT_MS : DEFAULT_REQUEST_TIMEOUT_MS)
  );
}

export function awaitPhiRpcResponse(
  response: Effect.Effect<unknown, PhiRpcError>,
  transportDown: Effect.Effect<never, PhiRpcError>,
  record: PhiRpcRecord,
  timeoutMs?: number,
): Effect.Effect<unknown, PhiRpcError> {
  const resolvedTimeoutMs = phiRpcRequestTimeoutMs(record, timeoutMs);
  return Effect.raceFirst(response, transportDown).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(resolvedTimeoutMs),
      orElse: () =>
        Effect.fail(
          new PhiRpcError({
            operation: String(record["type"] ?? "request"),
            detail: `timed out after ${resolvedTimeoutMs}ms`,
          }),
        ),
    }),
  );
}

interface PendingPhiRequest {
  readonly deferred: Deferred.Deferred<unknown, PhiRpcError>;
}

export function splitPhiJsonlChunks(
  buffer: string,
  chunk: string,
): readonly [ReadonlyArray<string>, string] {
  const combined = buffer + chunk;
  const parts = combined.split("\n");
  const remainder = parts.pop() ?? "";
  const lines = parts
    .map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line))
    .filter((line) => line.length > 0);
  return [lines, remainder];
}

const UnknownFromJsonString = Schema.fromJsonString(Schema.Unknown);
const decodeJsonLine = Schema.decodeSync(UnknownFromJsonString);
const encodeJsonLine = Schema.encodeSync(UnknownFromJsonString);
const phiTextEncoder = new TextEncoder();

function summarizePhiError(error: unknown): string {
  const text = typeof error === "string" ? error : JSON.stringify(error);
  if (text === undefined) return "unknown error";
  return text.length > PHI_ERROR_DETAIL_MAX_CHARS
    ? `${text.slice(0, PHI_ERROR_DETAIL_MAX_CHARS)}…`
    : text;
}

function describePhiStdoutClosure(exitCode: number | undefined): string {
  if (exitCode === undefined || !Number.isFinite(exitCode)) {
    return "phi process closed stdout";
  }
  return `phi process exited with code ${exitCode}`;
}

function parsePhiRecord(line: string): PhiRpcRecord | undefined {
  try {
    const parsed: unknown = decodeJsonLine(line);
    return Predicate.isObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

const terminatePhiProcess = (kill: (signal: NodeJS.Signals) => boolean, hasExited: () => boolean) =>
  Effect.gen(function* () {
    if (hasExited()) return;
    if (!kill("SIGTERM")) return;
    yield* Effect.sleep(TERMINATION_GRACE);
    if (hasExited()) return;
    kill("SIGKILL");
  });

export const makePhiRpcConnection = Effect.fnUntraced(function* (options: PhiRpcSpawnOptions) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = yield* HostProcessPlatform;
  const scope = yield* Effect.scope;

  const spawnCommand = yield* resolveSpawnCommand(options.command, [...options.args], {
    env: options.env,
  }).pipe(Effect.mapError((cause) => new PhiRpcError({ operation: "spawn", cause })));
  const child = yield* spawner
    .spawn(
      ChildProcess.make(spawnCommand.command, spawnCommand.args, {
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        env: options.env,
        extendEnv: false,
        shell: spawnCommand.shell,
        detached: platform !== "win32",
      }),
    )
    .pipe(Effect.mapError((cause) => new PhiRpcError({ operation: "spawn", cause })));

  let childExited = false;
  let diagnosingStdoutClose = false;

  const killProcessGroup = (signal: NodeJS.Signals): boolean => {
    try {
      process.kill(platform === "win32" ? Number(child.pid) : -Number(child.pid), signal);
      return true;
    } catch {
      return false;
    }
  };

  const hasExited = (): boolean => {
    if (childExited) return true;
    try {
      process.kill(platform === "win32" ? Number(child.pid) : -Number(child.pid), 0);
      return false;
    } catch {
      return true;
    }
  };

  const terminateWindowsTree = Effect.gen(function* () {
    if (hasExited()) return;
    const taskkill = yield* spawner.spawn(
      ChildProcess.make("taskkill", ["/PID", String(child.pid), "/T", "/F"]),
    );
    yield* taskkill.exitCode;
  }).pipe(Effect.scoped, Effect.ignore);

  const terminateProcess =
    platform === "win32" ? terminateWindowsTree : terminatePhiProcess(killProcessGroup, hasExited);

  yield* Scope.addFinalizer(scope, terminateProcess.pipe(Effect.ignore, Effect.uninterruptible));

  const pendingRequests = new Map<string, PendingPhiRequest>();
  const events = yield* Queue.unbounded<PhiRpcRecord, PhiRpcError>();
  const outgoing = yield* Queue.unbounded<Uint8Array, PhiRpcError>();
  const transportDown = yield* Deferred.make<never, PhiRpcError>();
  const exitDeferred = yield* Deferred.make<number, PhiRpcError>();
  let nextRequestId = 0;

  const failTransport = (error: PhiRpcError) =>
    Effect.gen(function* () {
      const claimed = yield* Deferred.fail(transportDown, error);
      if (!claimed) return;
      for (const [key, pending] of pendingRequests) {
        pendingRequests.delete(key);
        yield* Deferred.fail(pending.deferred, error);
      }
      yield* Queue.fail(outgoing, error);
      yield* Queue.fail(events, error);
    });

  const routeRecord = (record: PhiRpcRecord) =>
    Effect.gen(function* () {
      if (record["type"] === "response" && typeof record["id"] === "string") {
        const pending = pendingRequests.get(record["id"]);
        if (pending !== undefined) {
          pendingRequests.delete(record["id"]);
          if (record["success"] === true) {
            yield* Deferred.succeed(pending.deferred, record["data"]);
          } else {
            yield* Deferred.fail(
              pending.deferred,
              new PhiRpcError({
                operation: String(record["command"] ?? "request"),
                detail: summarizePhiError(record["error"]),
                ...(record["error"] === undefined ? {} : { cause: record["error"] }),
              }),
            );
          }
          return;
        }
      }
      yield* Queue.offer(events, record);
    });

  yield* child.exitCode.pipe(
    Effect.matchEffect({
      onFailure: (cause) =>
        Deferred.fail(exitDeferred, new PhiRpcError({ operation: "exit", cause })),
      onSuccess: (code) =>
        Effect.suspend(() => {
          childExited = true;
          return Deferred.succeed(exitDeferred, Number(code));
        }),
    }),
    Effect.forkIn(scope),
  );

  yield* Effect.gen(function* () {
    let buffer = "";
    yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.runForEach((chunk) =>
        Effect.gen(function* () {
          const [lines, remainder] = splitPhiJsonlChunks(buffer, chunk);
          buffer = remainder;
          for (const line of lines) {
            const record = parsePhiRecord(line);
            if (record === undefined) {
              const error = new PhiRpcError({
                operation: "protocol",
                detail: `received malformed JSONL record (${line.length} characters)`,
              });
              yield* failTransport(error);
              yield* terminateProcess;
              return;
            }
            yield* routeRecord(record);
          }
        }),
      ),
    );
    const trailing = buffer.length > 0 ? parsePhiRecord(buffer) : undefined;
    if (trailing !== undefined) {
      yield* routeRecord(trailing);
    } else if (buffer.length > 0) {
      const error = new PhiRpcError({
        operation: "protocol",
        detail: `received malformed trailing JSONL record (${buffer.length} characters)`,
      });
      yield* failTransport(error);
      yield* terminateProcess;
    }
  }).pipe(
    Effect.matchCauseEffect({
      onFailure: (cause) => failTransport(new PhiRpcError({ operation: "read", cause })),
      onSuccess: () =>
        Effect.gen(function* () {
          diagnosingStdoutClose = true;
          const polled = yield* Deferred.poll(exitDeferred);
          const maybeExitCode = Option.isSome(polled)
            ? yield* polled.value.pipe(
                Effect.map(Option.some),
                Effect.orElseSucceed(() => Option.none<number>()),
              )
            : yield* Deferred.await(exitDeferred).pipe(
                Effect.timeoutOption(Duration.millis(250)),
                Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
                Effect.orElseSucceed(() => Option.none<number>()),
              );
          return yield* failTransport(
            new PhiRpcError({
              operation: "read",
              detail: describePhiStdoutClosure(
                Option.isSome(maybeExitCode) ? maybeExitCode.value : undefined,
              ),
            }),
          );
        }),
    }),
    Effect.forkIn(scope),
  );

  yield* child.stderr.pipe(
    Stream.decodeText(),
    Stream.runForEach((chunk) =>
      chunk.trim().length === 0
        ? Effect.void
        : Effect.logDebug("Phi stderr", { stderrLength: chunk.length }),
    ),
    Effect.ignore,
    Effect.forkIn(scope),
  );

  yield* Stream.fromQueue(outgoing).pipe(
    Stream.run(child.stdin),
    Effect.catchCause((cause) =>
      diagnosingStdoutClose
        ? Effect.void
        : failTransport(new PhiRpcError({ operation: "write", cause })),
    ),
    Effect.forkIn(scope),
  );

  const send = (record: PhiRpcRecord): Effect.Effect<void, PhiRpcError> =>
    Effect.gen(function* () {
      const accepted = yield* Queue.offer(
        outgoing,
        phiTextEncoder.encode(`${encodeJsonLine(record)}\n`),
      );
      if (!accepted) {
        return yield* Deferred.await(transportDown);
      }
    });

  const request = (record: PhiRpcRecord, timeoutMs?: number): Effect.Effect<unknown, PhiRpcError> =>
    Effect.gen(function* () {
      const id = `p3-${nextRequestId++}`;
      const deferred = yield* Deferred.make<unknown, PhiRpcError>();
      pendingRequests.set(id, { deferred });
      yield* send({ ...record, id }).pipe(
        Effect.tapError(() => Effect.sync(() => pendingRequests.delete(id))),
      );
      return yield* awaitPhiRpcResponse(
        Deferred.await(deferred),
        Deferred.await(transportDown),
        record,
        timeoutMs,
      ).pipe(
        Effect.onInterrupt(() => Effect.sync(() => pendingRequests.delete(id))),
        Effect.onError(() => Effect.sync(() => pendingRequests.delete(id))),
      );
    });

  return {
    send,
    request,
    events,
    exited: Deferred.await(exitDeferred),
    terminate: terminateProcess.pipe(Effect.ignore, Effect.uninterruptible),
  } satisfies PhiRpcConnection;
});
