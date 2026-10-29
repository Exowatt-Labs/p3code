import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { ComposerSpeechButton, ComposerSpeechRecordingPill } from "./ExowattComposerSpeechButton";

const errorState: VoiceInputState = {
  phase: "error",
  error: "Cloud dictation is unavailable: the LLM gateway is currently rejecting audio.",
  errorAction: "retry",
};

describe("ComposerSpeechRecordingPill", () => {
  it("renders the transcription error instead of unmounting, with no stop/check button", async () => {
    await using screen = await render(
      <ComposerSpeechRecordingPill
        state={errorState}
        progress={null}
        level={0}
        onStop={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.container.textContent).toContain(
      "Cloud dictation is unavailable: the LLM gateway is currently rejecting audio.",
    );
    await expect
      .element(screen.getByRole("button", { name: "Dismiss voice input error" }))
      .toBeInTheDocument();
    expect(screen.container.querySelector('button[aria-label="Finish voice input"]')).toBeNull();
  });

  it("keeps the plain mic button hidden while the error pill would be shown", async () => {
    await using screen = await render(
      <ComposerSpeechButton
        state={errorState}
        progress={null}
        onStart={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.container.querySelector("button")).toBeNull();
  });
});
