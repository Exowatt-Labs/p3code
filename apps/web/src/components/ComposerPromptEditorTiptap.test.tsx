// @vitest-environment jsdom
import { act, useLayoutEffect, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from "./ComposerPromptEditorTiptap";

let root: Root;
let container: HTMLDivElement;
let editor: ComposerPromptEditorHandle | null;

function ComposerProbe({ initial, richText }: { initial: string; richText: boolean }) {
  const [value, setValue] = useState(initial);
  const [cursor, setCursor] = useState(initial.length);
  const ref = useRef<ComposerPromptEditorHandle>(null);
  useLayoutEffect(() => {
    editor = ref.current;
  });
  return (
    <ComposerPromptEditorTiptap
      value={value}
      cursor={cursor}
      richTextEnabled={richText}
      contextRecords={new Map()}
      skills={[]}
      disabled={false}
      placeholder="Prompt"
      onPaste={() => {}}
      editorRef={ref}
      onChange={(next, nextCursor) => {
        setValue(next);
        setCursor(nextCursor);
      }}
      onCommandKeyDown={() => false}
    />
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Range.prototype.getClientRects = () =>
    ({ length: 0, item: () => null }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function pressShiftEnter() {
  await act(async () => {
    container.querySelector<HTMLElement>("[data-testid=composer-editor]")!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
}

describe("composer dictation selection", () => {
  it("reports the selected text range instead of collapsing it to the caret", async () => {
    await act(() => root.render(<ComposerProbe initial="replace target now" richText={false} />));
    await act(() => editor!.focusAt(8));
    const paragraph = container.querySelector('[data-testid="composer-editor"] p')!;
    const text = paragraph.firstChild!;
    const range = document.createRange();
    range.setStart(text, 8);
    range.setEnd(text, 14);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    await act(async () => document.dispatchEvent(new Event("selectionchange")));

    expect(editor!.readSnapshot().value).toBe("replace target now");
    expect(editor!.readSelectionRange()).toEqual({ start: 8, end: 14 });
  });
});

describe("composer list continuation before trailing paragraph", () => {
  it.each([
    { richText: true, separator: "\n" },
    { richText: true, separator: "\n\n" },
    { richText: false, separator: "\n" },
    { richText: false, separator: "\n\n" },
  ])(
    "keeps a new item before the following paragraph (rich: $richText, separator: $separator)",
    async ({ richText, separator }) => {
      const before = "- first\n- last";
      const initial = `${before}${separator}following paragraph`;
      await act(() => root.render(<ComposerProbe initial={initial} richText={richText} />));
      await act(() => editor!.focusAt(before.length));
      await pressShiftEnter();
      expect(editor!.readSnapshot().value).toBe(`${before}\n- ${separator}following paragraph`);
      expect(editor!.readSnapshot().expandedCursor).toBe(`${before}\n- `.length);
      const anchor = window.getSelection()?.anchorNode;
      expect(anchor?.parentElement?.closest("p")?.textContent).toBe("- ");
      await pressShiftEnter();
      expect(editor!.readSnapshot().value).toBe(`${before}\n${separator}following paragraph`);
      expect(editor!.readSnapshot().expandedCursor).toBe(`${before}\n`.length);
    },
  );

  it("continues after marked text without formatting the next marker", async () => {
    const initial = "- **last**\nfollowing paragraph";
    await act(() => root.render(<ComposerProbe initial={initial} richText />));
    await act(() => editor!.focusAt(initial.indexOf("\nfollowing")));
    await pressShiftEnter();
    expect(editor!.readSnapshot().value).toBe("- **last**\n- \nfollowing paragraph");
    expect(editor!.readSnapshot().expandedCursor).toBe("- **last**\n- ".length);
  });

  it("continues a task item before trailing text and exits on empty", async () => {
    const initial = "- [ ] first\n- [ ] last\n\nfollowing paragraph";
    await act(() => root.render(<ComposerProbe initial={initial} richText />));
    await act(() => editor!.focusAt(initial.indexOf("\n\nfollowing")));
    await pressShiftEnter();
    expect(editor!.readSnapshot().value).toBe(
      "- [ ] first\n- [ ] last\n- [ ] \n\nfollowing paragraph",
    );
    expect(editor!.readSnapshot().expandedCursor).toBe("- [ ] first\n- [ ] last\n- [ ] ".length);
    await pressShiftEnter();
    expect(editor!.readSnapshot().value).toBe(initial.replace("\n\nfollowing", "\n\n\nfollowing"));
  });

  it("splits an item at the caret without moving the rest of the item", async () => {
    const initial = "- first\nfollowing paragraph";
    await act(() => root.render(<ComposerProbe initial={initial} richText />));
    await act(() => editor!.focusAt("- fi".length));
    await pressShiftEnter();
    expect(editor!.readSnapshot().value).toBe("- fi\n- rst\nfollowing paragraph");
    expect(editor!.readSnapshot().expandedCursor).toBe("- fi\n- ".length);
  });

  it("continues an item in the middle without displacing later items", async () => {
    const initial = "- first\n- middle\n- last\nfollowing paragraph";
    await act(() => root.render(<ComposerProbe initial={initial} richText />));
    await act(() => editor!.focusAt(initial.indexOf("\n- last")));
    await pressShiftEnter();
    expect(editor!.readSnapshot().value).toBe("- first\n- middle\n- \n- last\nfollowing paragraph");
    expect(editor!.readSnapshot().expandedCursor).toBe("- first\n- middle\n- ".length);
  });
});
