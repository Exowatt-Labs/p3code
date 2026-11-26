import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { useComposerMultilinePrompt } from "./useComposerMultilinePrompt";

function Composer({
  text,
  placeholder,
  width = 200,
}: {
  readonly text: string;
  readonly placeholder?: string;
  readonly width?: number;
}) {
  const [multiline, wide, observeBody] = useComposerMultilinePrompt();
  // The stacked layout: the body above a row whose controls are packed at the right edge.
  return (
    <div style={{ width, lineHeight: "20px" }}>
      <div ref={observeBody} style={{ position: "relative" }}>
        <div data-testid="composer-editor" contentEditable suppressContentEditableWarning>
          <p style={{ margin: 0 }}>{text}</p>
        </div>
        {placeholder ? (
          <div data-composer-placeholder="" style={{ position: "absolute", inset: 0 }}>
            {placeholder}
          </div>
        ) : null}
      </div>
      <div data-chat-composer-actions style={{ display: "flex", justifyContent: "flex-end" }}>
        <button type="button" style={{ width: 200 }}>
          Model
        </button>
      </div>
      <output>{`${multiline ? "multiline" : "single line"} ${wide ? "wide" : "fits"}`}</output>
    </div>
  );
}

it("notices when typing makes the prompt wrap", async () => {
  await using screen = await render(<Composer text="short" />, { router: false });
  await expect.element(screen.getByText(/^single line/)).toBeInTheDocument();
  await screen.rerender(<Composer text={"a long prompt that wraps ".repeat(6)} />);
  await expect.element(screen.getByText(/^multiline/)).toBeInTheDocument();
});

it("leaves the slim row before a one-line prompt reaches its controls", async () => {
  await using screen = await render(<Composer text="hi" width={400} />, { router: false });
  await expect.element(screen.getByText("single line fits")).toBeInTheDocument();
  // One line in 400px, but wider than the room the slim row leaves beside a 200px control.
  await screen.rerender(<Composer text="a medium length prompt here" width={400} />);
  await expect.element(screen.getByText("single line wide")).toBeInTheDocument();
  // Once the composer widens, the same prompt fits beside the controls again.
  await screen.rerender(<Composer text="a medium length prompt here" width={900} />);
  await expect.element(screen.getByText("single line fits")).toBeInTheDocument();
});

it("counts a long placeholder suggestion as wide", async () => {
  await using screen = await render(<Composer text="" placeholder="Message…" width={400} />, {
    router: false,
  });
  await expect.element(screen.getByText("single line fits")).toBeInTheDocument();
  await screen.rerender(
    <Composer text="" placeholder="Add rate limiting to the telemetry endpoint" width={400} />,
  );
  await expect.element(screen.getByText("single line wide")).toBeInTheDocument();
});
