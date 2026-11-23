import { XIcon } from "lucide-react";

import { Button } from "../ui/button";

/** exowatt: suggested next prompts above the composer; a tap sends one. */
export function ComposerPromptChips({
  prompts,
  onPick,
  onDismiss,
}: {
  readonly prompts: ReadonlyArray<string>;
  readonly onPick: (prompt: string) => void;
  readonly onDismiss: () => void;
}) {
  return (
    <div
      role="group"
      aria-label="Suggested prompts"
      data-chat-composer-prompt-chips="true"
      className="mb-2 flex flex-wrap items-center gap-1.5 px-1"
    >
      {prompts.map((prompt) => (
        <Button
          key={prompt}
          variant="glass"
          size="sm-multiline"
          className="max-w-full text-left"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => onPick(prompt)}
        >
          {prompt}
        </Button>
      ))}
      <Button
        variant="ghost-muted"
        size="icon-sm-pill"
        aria-label="Hide suggested prompts"
        onPointerDown={(event) => event.preventDefault()}
        onClick={onDismiss}
      >
        <XIcon />
      </Button>
    </div>
  );
}
