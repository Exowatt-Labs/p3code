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

  it("shows the tail of a long preview, not the start, so the newest words stay visible", async () => {
    const longText =
      "the purple hedgehog ordered forty seven umbrellas before the storm arrived unexpectedly this afternoon";
    const recordingWithLongPartial: VoiceInputState = {
      phase: "recording",
      error: null,
      errorAction: null,
      partialText: longText,
    };
    await using screen = await render(
      <ComposerSpeechRecordingPill
        state={recordingWithLongPartial}
        progress={null}
        level={0}
        onStop={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    // The raw 60-char tail starts mid-word ("brellas before..."); the pill
    // breaks at the next word boundary instead of showing a cut-off word.
    const tail = "before the storm arrived unexpectedly this afternoon";
    await expect
      .element(screen.getByTestId("voice-partial-text"))
      .toHaveTextContent(`\u2026${tail}`);
    // The oldest words are gone from the pill's own text, even though the
    // full text is still available on hover via the tooltip.
    expect(screen.getByTestId("voice-partial-text").element().textContent).not.toContain(
      "the purple hedgehog",
    );
  });

  it("clips an overflowing preview from its start, not its end, so the newest words stay visible even when it overflows the pill", async () => {
    // Re-review finding: `truncate`'s plain LTR ellipsis clips the *right*
    // end, hiding the newest words again even though `partialTextPreview`
    // already selected the tail. No Tailwind CSS is loaded in this component
    // test, so this asserts the overflow-direction mechanism itself instead.
    const longText =
      "the purple hedgehog ordered forty seven umbrellas before the storm arrived unexpectedly this afternoon";
    const recordingWithLongPartial: VoiceInputState = {
      phase: "recording",
      error: null,
      errorAction: null,
      partialText: longText,
    };
    await using screen = await render(
      <ComposerSpeechRecordingPill
        state={recordingWithLongPartial}
        progress={null}
        level={0}
        onStop={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const element = screen.getByTestId("voice-partial-text").element() as HTMLElement;
    expect(element.getAttribute("dir")).toBe("rtl");
    expect(element.className).toMatch(/\boverflow-hidden\b/);
    expect(element.className).toMatch(/\btext-ellipsis\b/);
    expect(element.className).toMatch(/\bwhitespace-nowrap\b/);
    expect(element.className).not.toMatch(/\btruncate\b/);
    const inner = element.querySelector("bdi");
    expect(inner?.getAttribute("dir")).toBe("ltr");
    expect(inner?.textContent).toBe(`\u2026before the storm arrived unexpectedly this afternoon`);
  });

  it("slices the preview tail by code point, not UTF-16 unit, so a surrogate pair stays intact", async () => {
    // Each emoji below is one code point but two UTF-16 code units; a naive
    // `string.slice` on units can split the pair and render \uFFFD.
    const prefix = "word ".repeat(20);
    const longText = `${prefix}\u{1F600}\u{1F601}\u{1F602}`;
    const recordingWithEmoji: VoiceInputState = {
      phase: "recording",
      error: null,
      errorAction: null,
      partialText: longText,
    };
    await using screen = await render(
      <ComposerSpeechRecordingPill
        state={recordingWithEmoji}
        progress={null}
        level={0}
        onStop={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const text = screen.getByTestId("voice-partial-text").element().textContent ?? "";
    expect(text.endsWith("\u{1F600}\u{1F601}\u{1F602}")).toBe(true);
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
