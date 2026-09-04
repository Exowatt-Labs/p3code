import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as NodeOS from "node:os";

const MAX_HEADER_BYTES = 1024 * 1024;
const MAX_HEADER_LINES = 1_000;

export interface PhiSessionAdoptionInput {
  readonly sessionPath: string;
  readonly effectiveCwd: string;
  /** Test seam; production defaults to Phi's configured agent directory. */
  readonly agentDir?: string;
}

export interface ValidatedPhiSessionAdoption {
  readonly schemaVersion: 1;
  readonly sessionPath: string;
}

export class PhiSessionAdoptionValidationError extends Schema.TaggedErrorClass<PhiSessionAdoptionValidationError>()(
  "PhiSessionAdoptionValidationError",
  {
    issue: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.issue;
  }
}

export function phiAgentDirectory(): string {
  const configured = process.env.PHI_CODING_AGENT_DIR?.trim();
  return configured || `${NodeOS.homedir()}/.pi/agent`;
}

export function phiSessionPathFromResumeCursor(cursor: unknown): string | undefined {
  if (typeof cursor !== "object" || cursor === null) return undefined;
  const value = cursor as Record<string, unknown>;
  return value.schemaVersion === 1 && typeof value.sessionPath === "string"
    ? value.sessionPath
    : undefined;
}

function isWithin(path: Path.Path, root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== "..");
}

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

function readSessionCwd(header: string): Effect.Effect<string, PhiSessionAdoptionValidationError> {
  const lines = header.split(/\r?\n/, MAX_HEADER_LINES + 1);
  for (const line of lines.slice(0, MAX_HEADER_LINES)) {
    if (line.trim().length === 0) continue;
    let record: unknown;
    try {
      record = decodeJson(line);
    } catch (cause) {
      return Effect.fail(
        new PhiSessionAdoptionValidationError({
          issue: "Phi session transcript contains invalid JSON before its session header.",
          cause,
        }),
      );
    }
    if (
      typeof record === "object" &&
      record !== null &&
      (record as Record<string, unknown>).type === "session"
    ) {
      const cwd = (record as Record<string, unknown>).cwd;
      return typeof cwd === "string" && cwd.trim().length > 0
        ? Effect.succeed(cwd)
        : Effect.fail(
            new PhiSessionAdoptionValidationError({
              issue: "Phi session header does not contain a working directory.",
            }),
          );
    }
  }
  return Effect.fail(
    new PhiSessionAdoptionValidationError({
      issue:
        header.length >= MAX_HEADER_BYTES
          ? "Phi session header was not found near the start of the transcript."
          : "Phi session transcript has no session header.",
    }),
  );
}

export const validatePhiSessionAdoption = Effect.fn("validatePhiSessionAdoption")(function* (
  input: PhiSessionAdoptionInput,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const requested = path.resolve(input.sessionPath);
  if (path.extname(requested) !== ".jsonl") {
    return yield* new PhiSessionAdoptionValidationError({
      issue: "Phi session transcript must be a .jsonl file.",
    });
  }

  const sessionsRoot = yield* fs
    .realPath(path.join(path.resolve(input.agentDir ?? phiAgentDirectory()), "sessions"))
    .pipe(
      Effect.mapError(
        (cause) =>
          new PhiSessionAdoptionValidationError({
            issue: "Phi sessions directory is unavailable.",
            cause,
          }),
      ),
    );
  const canonicalSessionPath = yield* fs.realPath(requested).pipe(
    Effect.mapError(
      (cause) =>
        new PhiSessionAdoptionValidationError({
          issue: "Phi session transcript does not exist.",
          cause,
        }),
    ),
  );
  if (!isWithin(path, sessionsRoot, canonicalSessionPath)) {
    return yield* new PhiSessionAdoptionValidationError({
      issue: "Phi session transcript must be inside the configured Phi sessions directory.",
    });
  }
  const stat = yield* fs.stat(canonicalSessionPath).pipe(
    Effect.mapError(
      (cause) =>
        new PhiSessionAdoptionValidationError({
          issue: "Phi session transcript could not be inspected.",
          cause,
        }),
    ),
  );
  if (stat.type !== "File") {
    return yield* new PhiSessionAdoptionValidationError({
      issue: "Phi session transcript is not a regular file.",
    });
  }

  const header = yield* fs
    .stream(canonicalSessionPath, { bytesToRead: MAX_HEADER_BYTES, chunkSize: 64 * 1024 })
    .pipe(
      Stream.decodeText(),
      Stream.runFold(
        () => "",
        (all, chunk) => all + chunk,
      ),
      Effect.mapError(
        (cause) =>
          new PhiSessionAdoptionValidationError({
            issue: "Phi session transcript could not be read.",
            cause,
          }),
      ),
    );
  const recordedCwd = yield* readSessionCwd(header);
  const canonicalRecordedCwd = yield* fs
    .realPath(path.resolve(recordedCwd))
    .pipe(Effect.orElseSucceed(() => path.resolve(recordedCwd)));
  const canonicalEffectiveCwd = yield* fs
    .realPath(path.resolve(input.effectiveCwd))
    .pipe(Effect.orElseSucceed(() => path.resolve(input.effectiveCwd)));
  if (canonicalRecordedCwd !== canonicalEffectiveCwd) {
    return yield* new PhiSessionAdoptionValidationError({
      issue: `Phi session belongs to '${recordedCwd}', not thread workspace '${input.effectiveCwd}'.`,
    });
  }

  return { schemaVersion: 1 as const, sessionPath: canonicalSessionPath };
});
