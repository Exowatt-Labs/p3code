import { expect, it } from "vite-plus/test";
import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";

import { resolveSpeechPresentation } from "./ExowattComposerSpeechButton";

const state = (phase: VoiceInputState["phase"]): VoiceInputState => ({
  phase,
  error: phase === "error" ? "Microphone access is required" : null,
  errorAction: phase === "error" ? "settings" : null,
});

it("keeps the microphone control small and switches to a stop/cancel presentation while active", () => {
  expect(resolveSpeechPresentation(state("idle"), null)).toMatchObject({
    showsConfirm: false,
  });
  expect(resolveSpeechPresentation(state("recording"), null)).toMatchObject({
    status: "Recording",
    showsConfirm: true,
    confirmEnabled: true,
  });
  expect(resolveSpeechPresentation(state("transcribing"), null).status).toBe("Transcribing");
});

it("surfaces unsupported/permission errors without hiding the composer", () => {
  expect(resolveSpeechPresentation(state("error"), null).status).toBe(
    "Microphone access is required",
  );
});
