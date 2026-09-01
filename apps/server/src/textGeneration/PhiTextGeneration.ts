import { TextGenerationError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type * as TextGeneration from "./TextGeneration.ts";

/**
 * Stable Phi adapter owns interactive coding sessions only. P3's ancillary
 * title/branch/PR writers remain separately configurable until the V2 driver
 * can share one native Phi lifecycle safely.
 */
export const makePhiTextGeneration = (): TextGeneration.TextGeneration["Service"] => {
  const unsupported = (operation: string) =>
    Effect.fail(
      new TextGenerationError({
        operation,
        detail:
          "Phi ancillary text generation is unavailable in the temporary stable adapter; choose a dedicated text-generation provider.",
      }),
    );

  return {
    generateSubagentIcon: () => unsupported("generateSubagentIcon"),
    generateCommitMessage: () => unsupported("generateCommitMessage"),
    generatePrContent: () => unsupported("generatePrContent"),
    generateBranchName: () => unsupported("generateBranchName"),
    generateThreadTitle: () => unsupported("generateThreadTitle"),
  };
};
