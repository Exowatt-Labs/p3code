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
    // The confirm control would be labelled with the error text, so assert the dismiss button
    // is the only control rather than looking for a specific confirm label.
    expect(screen.getByRole("button").elements()).toHaveLength(1);
  });

  it("keeps the plain mic button hidden while the error pill would be shown", async () => {
    await using screen = await render(
      <ComposerSpeechButton state={errorState} progress={null} onStart={vi.fn()} />,
    );
    await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
  });

  it("shows the live dictation preview as provisional text, not the waveform", async () => {
    const recordingWithPartial: VoiceInputState = {
      phase: "recording",
      error: null,
      errorAction: null,
      partialText: "the purple hedgehog ordered forty seven",
    };
    await using screen = await render(
      <ComposerSpeechRecordingPill
        state={recordingWithPartial}
        progress={null}
        level={0}
        onStop={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    await expect
      .element(screen.getByTestId("voice-partial-text"))
      .toHaveTextContent("the purple hedgehog ordered forty seven");
  });

  it("shows the waveform, not provisional text, while recording without a partial yet", async () => {
    const recordingWithoutPartial: VoiceInputState = {
      phase: "recording",
      error: null,
      errorAction: null,
    };
    await using screen = await render(
      <ComposerSpeechRecordingPill
        state={recordingWithoutPartial}
        progress={null}
        level={0}
        onStop={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    await expect.element(screen.getByTestId("voice-partial-text")).not.toBeInTheDocument();
  });
});
