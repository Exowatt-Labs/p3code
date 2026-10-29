import { createRef, useState } from "react";
import { expect, it } from "vite-plus/test";

import { render } from "../../test/render";
import { ComposerPromptEditor, type ComposerPromptEditorHandle } from "./ComposerPromptEditor";

type Preview = { text: string; highlightStart: number; highlightEnd: number } | null;

function Composer(props: { value: string; speechPreview: Preview }) {
  const [value, setValue] = useState(props.value);
  return (
    <ComposerPromptEditor
      editorRef={createRef<ComposerPromptEditorHandle>()}
      value={value}
      cursor={value.length}
      speechPreview={props.speechPreview}
      contextRecords={new Map()}
      skills={[]}
      disabled={props.speechPreview !== null}
      placeholder=""
      onChange={(next) => setValue(next)}
      onPaste={() => {}}
    />
  );
}

// "Hello world" with the cursor after "Hello " (an empty selection at 6) and the partial
// "the purple hedgehog": `resolveSpeechPreview` (packages/client-runtime/src/voice-input/controller.ts)
// adds the trailing boundary space before "world", landing the highlighted span at [6, 26).
const helloWorldPreview: Preview = {
  text: "Hello the purple hedgehog world",
  highlightStart: 6,
  highlightEnd: 26,
};

it("shows the provisional transcript merged into the draft at the final commit's insertion point", async () => {
  await using screen = await render(
    <Composer value="Hello world" speechPreview={helloWorldPreview} />,
  );

  const overlay = screen.getByTestId("composer-speech-preview");
  await expect.element(overlay).toHaveTextContent("Hello the purple hedgehog world");

  const provisional = screen.getByTestId("composer-speech-preview-provisional");
  await expect.element(provisional).toHaveTextContent("the purple hedgehog");

  // The frozen editor underneath keeps showing the original draft; the preview
  // is an overlay, never a rewrite of the editor's own content.
  const editor = screen.getByTestId("composer-editor");
  expect(editor.element().textContent).toBe("Hello world");
});

it("exposes the overlay as the accessible read-only draft and hides the frozen editor from assistive tech", async () => {
  await using screen = await render(
    <Composer value="Hello world" speechPreview={helloWorldPreview} />,
  );

  const overlay = screen.getByRole("textbox", {
    name: "Message draft with dictation in progress",
  });
  await expect.element(overlay).toHaveAttribute("aria-readonly", "true");
  await expect.element(overlay).toHaveAttribute("aria-multiline", "true");
  await expect.element(overlay).toHaveTextContent("Hello the purple hedgehog world");

  // The frozen editor stays mounted (so recording can end mid-render without a
  // remount) but must not also be visible to a screen reader while the overlay
  // speaks for it.
  const editor = screen.getByTestId("composer-editor");
  expect(editor.element().closest('[aria-hidden="true"]')).not.toBeNull();

  await screen.rerender(<Composer value="Hello world" speechPreview={null} />);
  expect(editor.element().closest('[aria-hidden="true"]')).toBeNull();
});

it("leaves the draft untouched when the preview is cleared, as on cancel", async () => {
  await using screen = await render(
    <Composer value="Hello world" speechPreview={helloWorldPreview} />,
  );

  await screen.rerender(<Composer value="Hello world" speechPreview={null} />);

  await expect.element(screen.getByTestId("composer-speech-preview")).not.toBeInTheDocument();
  const editor = screen.getByTestId("composer-editor");
  expect(editor.element().textContent).toBe("Hello world");
});

it("preserves each paragraph's own text direction, matching the editor's per-block resolver", async () => {
  // A Hebrew paragraph between two English ones: each line keeps its own
  // direction instead of the whole merged draft going one way.
  const preview: Preview = {
    text: "Fix the bug\nתקן את הבאג\nDone",
    highlightStart: 0,
    highlightEnd: 0,
  };
  await using screen = await render(<Composer value={preview.text} speechPreview={preview} />);

  const overlay = screen.getByTestId("composer-speech-preview").element();
  const paragraphDirs = Array.from(overlay.children).map(
    (paragraph) => (paragraph as HTMLElement).dir,
  );
  expect(paragraphDirs).toEqual(["ltr", "rtl", "ltr"]);
});

it("renders the editor normally when there is no live preview", async () => {
  await using screen = await render(<Composer value="Hello world" speechPreview={null} />);

  await expect.element(screen.getByTestId("composer-speech-preview")).not.toBeInTheDocument();
  await expect.element(screen.getByTestId("composer-editor")).toBeVisible();
});

it("scrolls the preview to keep the newest dictated words in view as the transcript grows", async () => {
  const stem = "word ".repeat(6);
  const firstPartial = "short start";
  await using screen = await render(
    <Composer
      value={stem}
      speechPreview={{
        text: `${stem}${firstPartial}`,
        highlightStart: stem.length,
        highlightEnd: stem.length + firstPartial.length,
      }}
    />,
  );

  // No stylesheet is loaded in this component test, so the overlay's own
  // `max-h-52 overflow-y-auto` classes are inert; force a real scrollable box
  // with inline styles to exercise the auto-scroll effect itself.
  const overlay = screen.getByTestId("composer-speech-preview").element() as HTMLElement;
  overlay.style.cssText = "height: 32px; overflow-y: auto; white-space: pre-wrap;";
  expect(overlay.scrollTop).toBe(0);

  const longPartial = Array.from({ length: 40 }, (_, index) => `partialword${index}`).join(" ");
  await screen.rerender(
    <Composer
      value={stem}
      speechPreview={{
        text: `${stem}${longPartial}`,
        highlightStart: stem.length,
        highlightEnd: stem.length + longPartial.length,
      }}
    />,
  );

  expect(overlay.scrollTop).toBeGreaterThan(0);
});
