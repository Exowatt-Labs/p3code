/**
 * PhiTextGeneration – ancillary text generation through the Phi CLI.
 *
 * The stable Phi adapter owns interactive coding sessions over RPC. Thread
 * titles are produced separately by a one-shot `phi --print` run: no session
 * is persisted, no tools, extensions, skills, or context files are loaded, and
 * the prompt is delivered on stdin. The remaining ancillary writers (commit
 * messages, PR content, branch names, subagent icons) stay unsupported until
 * they have the same focused treatment.
 *
 * @module PhiTextGeneration
 */
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";

import { type ModelSelection, type PhiSettings, TextGenerationError } from "@t3tools/contracts";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";
import { extractJsonObject } from "@t3tools/shared/schemaJson";
import { resolveSpawnCommand } from "@t3tools/shared/shell";

import { DEFAULT_PHI_BINARY, parsePhiModelSlug } from "../provider/phi/PhiRpc.ts";
import * as TextGeneration from "./TextGeneration.ts";
import { buildThreadTitlePrompt } from "./TextGenerationPrompts.ts";
import { normalizeCliError, sanitizeThreadTitle } from "./TextGenerationUtils.ts";

const PHI_TIMEOUT_MS = 120_000;

const isTextGenerationError = Schema.is(TextGenerationError);

/**
 * `phi --print` flags for a self-contained generation run. `default` keeps
 * Phi's own configured default model; any `provider/model` slug is forwarded.
 * The thinking level rides the same `--model` flag as `:<level>` so a picker
 * choice applies to the one-shot too.
 */
export function buildPhiPrintArgs(modelSelection: ModelSelection): ReadonlyArray<string> {
  const args = [
    "--print",
    "--no-session",
    "--no-builtin-tools",
    "--no-extensions",
    "--no-context-files",
    "--no-skills",
    "--no-prompt-templates",
  ];
  const thinkingLevel = getModelSelectionStringOptionValue(modelSelection, "thinkingLevel");
  if (modelSelection.model !== "default" && parsePhiModelSlug(modelSelection.model) !== null) {
    args.push(
      "--model",
      thinkingLevel ? `${modelSelection.model}:${thinkingLevel}` : modelSelection.model,
    );
  } else if (thinkingLevel) {
    args.push("--thinking", thinkingLevel);
  }
  return args;
}

export const makePhiTextGeneration = Effect.fn("makePhiTextGeneration")(function* (
  phiSettings: PhiSettings,
  environment?: NodeJS.ProcessEnv,
) {
  const commandSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const resolvedEnvironment = environment ?? process.env;

  const unsupported = (operation: string) =>
    Effect.fail(
      new TextGenerationError({
        operation,
        detail:
          "Phi ancillary text generation is unavailable in the temporary stable adapter; choose a dedicated text-generation provider.",
      }),
    );

  const readStreamAsString = <E>(
    operation: string,
    stream: Stream.Stream<Uint8Array, E>,
  ): Effect.Effect<string, TextGenerationError> =>
    stream.pipe(
      Stream.decodeText(),
      Stream.runFold(
        () => "",
        (acc, chunk) => acc + chunk,
      ),
      Effect.mapError((cause) =>
        normalizeCliError("phi", operation, cause, "Failed to collect process output"),
      ),
    );

  const runPhiJson = Effect.fn("runPhiJson")(function* <S extends Schema.Top>({
    operation,
    cwd,
    prompt,
    outputSchemaJson,
    modelSelection,
  }: {
    operation: "generateThreadTitle";
    cwd: string;
    prompt: string;
    outputSchemaJson: S;
    modelSelection: ModelSelection;
  }): Effect.fn.Return<S["Type"], TextGenerationError, S["DecodingServices"]> {
    const runPhiCommand = Effect.fn("runPhiJson.runPhiCommand")(function* () {
      const spawnCommand = yield* resolveSpawnCommand(
        phiSettings.binaryPath || DEFAULT_PHI_BINARY,
        [...buildPhiPrintArgs(modelSelection)],
        { env: resolvedEnvironment },
      );
      const command = ChildProcess.make(spawnCommand.command, spawnCommand.args, {
        env: resolvedEnvironment,
        cwd,
        shell: spawnCommand.shell,
        stdin: {
          stream: Stream.encodeText(Stream.make(prompt)),
        },
      });

      const child = yield* commandSpawner
        .spawn(command)
        .pipe(
          Effect.mapError((cause) =>
            normalizeCliError("phi", operation, cause, "Failed to spawn Phi CLI process"),
          ),
        );

      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          readStreamAsString(operation, child.stdout),
          readStreamAsString(operation, child.stderr),
          child.exitCode.pipe(
            Effect.mapError((cause) =>
              normalizeCliError("phi", operation, cause, "Failed to read Phi CLI exit code"),
            ),
          ),
        ],
        { concurrency: "unbounded" },
      );

      if (exitCode !== 0) {
        const stderrDetail = stderr.trim();
        const stdoutDetail = stdout.trim();
        const detail = stderrDetail.length > 0 ? stderrDetail : stdoutDetail;
        return yield* new TextGenerationError({
          operation,
          detail:
            detail.length > 0
              ? `Phi CLI command failed: ${detail}`
              : `Phi CLI command failed with code ${exitCode}.`,
        });
      }

      return stdout;
    });

    const rawStdout = yield* runPhiCommand().pipe(
      Effect.scoped,
      Effect.timeoutOption(PHI_TIMEOUT_MS),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new TextGenerationError({ operation, detail: "Phi CLI request timed out." }),
            ),
          onSome: (value) => Effect.succeed(value),
        }),
      ),
    );

    const rawResult = rawStdout.trim();
    if (rawResult.length === 0) {
      return yield* new TextGenerationError({
        operation,
        detail: "Phi CLI returned empty output.",
      });
    }

    // Phi prints the assistant's text; the prompt asks for a JSON object but
    // models occasionally wrap it in prose or a code fence.
    const decodeOutput = Schema.decodeEffect(Schema.fromJsonString(outputSchemaJson));
    return yield* decodeOutput(extractJsonObject(rawResult)).pipe(
      Effect.catchTags({
        SchemaError: (cause) =>
          Effect.fail(
            new TextGenerationError({
              operation,
              detail: "Phi returned invalid structured output.",
              cause,
            }),
          ),
      }),
    );
  });

  const generateThreadTitle: TextGeneration.TextGeneration["Service"]["generateThreadTitle"] =
    Effect.fn("PhiTextGeneration.generateThreadTitle")(function* (input) {
      const { prompt, outputSchema } = buildThreadTitlePrompt({
        message: input.message,
        previousTitle: input.previousTitle,
        attachments: input.attachments,
      });

      const generated = yield* runPhiJson({
        operation: "generateThreadTitle",
        cwd: input.cwd,
        prompt,
        outputSchemaJson: outputSchema,
        modelSelection: input.modelSelection,
      }).pipe(
        Effect.mapError((cause) =>
          isTextGenerationError(cause)
            ? cause
            : new TextGenerationError({
                operation: "generateThreadTitle",
                detail: "Phi CLI request failed.",
                cause,
              }),
        ),
      );

      return {
        title: sanitizeThreadTitle(generated.title),
      };
    });

  return {
    generateSubagentIcon: () => unsupported("generateSubagentIcon"),
    generateCommitMessage: () => unsupported("generateCommitMessage"),
    generatePrContent: () => unsupported("generatePrContent"),
    generateBranchName: () => unsupported("generateBranchName"),
    generateThreadTitle,
  } satisfies TextGeneration.TextGeneration["Service"];
});
