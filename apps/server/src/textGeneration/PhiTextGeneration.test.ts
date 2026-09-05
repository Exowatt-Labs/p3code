import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { createModelSelection } from "@t3tools/shared/model";
import { expect } from "vite-plus/test";

import { PhiSettings, ProviderInstanceId, TextGenerationError } from "@t3tools/contracts";

import * as ServerConfig from "../config.ts";
import * as TextGeneration from "./TextGeneration.ts";
import { buildPhiPrintArgs, makePhiTextGeneration } from "./PhiTextGeneration.ts";

const decodePhiSettings = Schema.decodeSync(PhiSettings);

const PHI_INSTANCE = ProviderInstanceId.make("phi");
const DEFAULT_SELECTION = createModelSelection(PHI_INSTANCE, "default");
const SOL_SELECTION = createModelSelection(PHI_INSTANCE, "exowatt/sol");

const PhiTextGenerationTestLayer = ServerConfig.ServerConfig.layerTest(process.cwd(), {
  prefix: "t3code-phi-text-generation-test-",
}).pipe(Layer.provideMerge(NodeServices.layer));

/**
 * A stand-in `phi` binary. It records its argv and stdin to files next to
 * itself so tests can assert the one-shot contract, then prints `output`.
 */
function makeFakePhiBinary(
  dir: string,
  input: { output: string; exitCode?: number; stderr?: string },
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const binDir = path.join(dir, "bin");
    const phiPath = path.join(binDir, "phi");
    const argvPath = path.join(dir, "argv.txt");
    const stdinPath = path.join(dir, "stdin.txt");
    yield* fs.makeDirectory(binDir, { recursive: true });
    yield* fs.writeFileString(
      phiPath,
      [
        "#!/bin/sh",
        `printf '%s\\n' "$@" > '${argvPath}'`,
        `cat > '${stdinPath}'`,
        ...(input.stderr !== undefined ? [`printf '%s\\n' '${input.stderr}' >&2`] : []),
        "cat <<'__T3CODE_FAKE_PHI_OUTPUT__'",
        input.output,
        "__T3CODE_FAKE_PHI_OUTPUT__",
        `exit ${input.exitCode ?? 0}`,
        "",
      ].join("\n"),
    );
    yield* fs.chmod(phiPath, 0o755);
    const readArgv = fs.readFileString(argvPath).pipe(
      Effect.map((raw) => raw.split("\n").filter((line) => line.length > 0)),
      Effect.orDie,
    );
    const readStdin = fs.readFileString(stdinPath).pipe(Effect.orDie);
    return { phiPath, readArgv, readStdin };
  });
}

function withFakePhi<A, E, R>(
  input: { output: string; exitCode?: number; stderr?: string },
  effectFn: (
    textGeneration: TextGeneration.TextGeneration["Service"],
    fake: { readArgv: Effect.Effect<ReadonlyArray<string>>; readStdin: Effect.Effect<string> },
  ) => Effect.Effect<A, E, R>,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-phi-text-" });
    const fake = yield* makeFakePhiBinary(tempDir, input);
    const config = decodePhiSettings({ binaryPath: fake.phiPath });
    const textGeneration = yield* makePhiTextGeneration(config, process.env);
    return yield* effectFn(textGeneration, fake);
  }).pipe(Effect.scoped);
}

it.layer(PhiTextGenerationTestLayer)("PhiTextGeneration", (it) => {
  it.effect("generates a sanitized thread title through a one-shot phi --print run", () =>
    withFakePhi(
      { output: '{"title": "  \\"Fix Phi Title Regeneration.\\"  "}' },
      (textGeneration, fake) =>
        Effect.gen(function* () {
          const generated = yield* textGeneration.generateThreadTitle({
            cwd: process.cwd(),
            message: "Regenerate title does nothing on my Phi thread",
            previousTitle: "New thread",
            modelSelection: SOL_SELECTION,
          });
          expect(generated.title).toBe("Fix Phi Title Regeneration.");

          const argv = yield* fake.readArgv;
          expect(argv).toContain("--print");
          expect(argv).toContain("--no-session");
          expect(argv).toContain("--no-builtin-tools");
          expect(argv).toContain("--no-extensions");
          expect(argv).toContain("--no-context-files");
          expect(argv.slice(argv.indexOf("--model"), argv.indexOf("--model") + 2)).toEqual([
            "--model",
            "exowatt/sol",
          ]);

          const stdin = yield* fake.readStdin;
          expect(stdin).toContain('The previous title was "New thread"');
          expect(stdin).toContain("Regenerate title does nothing on my Phi thread");
        }),
    ),
  );

  it.effect("tolerates prose around the JSON object", () =>
    withFakePhi(
      { output: 'Sure!\n```json\n{"title":"Phi Thread Titles"}\n```\n' },
      (textGeneration) =>
        Effect.gen(function* () {
          const generated = yield* textGeneration.generateThreadTitle({
            cwd: process.cwd(),
            message: "hello",
            modelSelection: DEFAULT_SELECTION,
          });
          expect(generated.title).toBe("Phi Thread Titles");
        }),
    ),
  );

  it.effect("surfaces a non-zero exit with stderr as a TextGenerationError", () =>
    withFakePhi({ output: "", exitCode: 3, stderr: "No model configured" }, (textGeneration) =>
      Effect.gen(function* () {
        const result = yield* textGeneration
          .generateThreadTitle({
            cwd: process.cwd(),
            message: "hello",
            modelSelection: DEFAULT_SELECTION,
          })
          .pipe(Effect.result);
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure).toBeInstanceOf(TextGenerationError);
          expect(result.failure.detail).toContain("No model configured");
        }
      }),
    ),
  );

  it.effect("fails on invalid structured output", () =>
    withFakePhi({ output: "just a sentence, no json" }, (textGeneration) =>
      Effect.gen(function* () {
        const result = yield* textGeneration
          .generateThreadTitle({
            cwd: process.cwd(),
            message: "hello",
            modelSelection: DEFAULT_SELECTION,
          })
          .pipe(Effect.result);
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure.detail).toContain("invalid structured output");
        }
      }),
    ),
  );

  it.effect("still reports the other ancillary writers as unsupported", () =>
    withFakePhi({ output: "{}" }, (textGeneration) =>
      Effect.gen(function* () {
        const result = yield* textGeneration
          .generateBranchName({
            cwd: process.cwd(),
            message: "hello",
            modelSelection: DEFAULT_SELECTION,
          })
          .pipe(Effect.result);
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure.detail).toContain("unavailable");
        }
      }),
    ),
  );
});

it("buildPhiPrintArgs keeps Phi's own default and forwards explicit models with thinking", () => {
  expect(buildPhiPrintArgs(DEFAULT_SELECTION)).not.toContain("--model");
  expect(buildPhiPrintArgs(SOL_SELECTION)).toEqual(
    expect.arrayContaining(["--model", "exowatt/sol"]),
  );
  const withThinking = createModelSelection(PHI_INSTANCE, "exowatt/sol", [
    { id: "thinkingLevel", value: "high" },
  ]);
  expect(buildPhiPrintArgs(withThinking)).toEqual(
    expect.arrayContaining(["--model", "exowatt/sol:high"]),
  );
  const defaultWithThinking = createModelSelection(PHI_INSTANCE, "default", [
    { id: "thinkingLevel", value: "low" },
  ]);
  expect(buildPhiPrintArgs(defaultWithThinking)).toEqual(
    expect.arrayContaining(["--thinking", "low"]),
  );
});
