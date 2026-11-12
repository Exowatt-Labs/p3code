// exowatt-speech-ghost-guard: the composer shows live dictation as ghost text in place of its
// frozen editor. If this fails during an upstream rebase, restore the editor's speechGhost prop.
import { createRef } from "react";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from "../ComposerPromptEditorTiptap";
import { resolveExowattSpeechGhost } from "~/speech/exowattSpeechGhost";

function composer(speechGhost: ReturnType<typeof resolveExowattSpeechGhost>) {
  return (
    <ComposerPromptEditorTiptap
      editorRef={createRef<ComposerPromptEditorHandle>()}
      value="Fix the bug"
      cursor={7}
      contextRecords={new Map()}
      skills={[]}
      disabled
      placeholder="Ask anything"
      speechGhost={speechGhost}
      onChange={() => {}}
      onPaste={() => {}}
    />
  );
}

it("shows live dictation as ghost text inside the composer, then the plain editor again", async () => {
  const ghost = resolveExowattSpeechGhost(
    { text: "Fix the bug", selection: { start: 7, end: 7 } },
    { committed: "", tentative: "login" },
    "en",
  );
  await using screen = await render(composer(ghost));
  const mirror = screen.container.querySelector<HTMLElement>(
    '[data-testid="composer-speech-ghost"]',
  );
  expect(mirror?.textContent).toBe("Fix the login bug");
  expect(
    screen.container.querySelector('[data-testid="composer-speech-ghost-text"]')?.textContent,
  ).toBe("login");
  // The frozen editor stays mounted but inert, so assistive tech reads one copy.
  const editor = screen.container.querySelector<HTMLElement>('[data-testid="composer-editor"]');
  expect(editor?.closest("[inert]")).not.toBeNull();

  await screen.rerender(composer(null));
  expect(screen.container.querySelector('[data-testid="composer-speech-ghost"]')).toBeNull();
  expect(editor?.isConnected && editor.closest("[inert]")).toBeFalsy();
});
