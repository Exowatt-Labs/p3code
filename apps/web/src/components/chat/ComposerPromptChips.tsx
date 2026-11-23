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
      className="flex flex-wrap items-center gap-1.5 px-3 pt-3"
    >
      {prompts.map((prompt) => (
        <Button
          key={prompt}
          variant="outline"
          size="xs"
          className="max-w-full"
          title={prompt}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => onPick(prompt)}
        >
          <span className="truncate">{prompt}</span>
        </Button>
      ))}
      <Button
        variant="ghost-muted"
        size="icon-xs"
        aria-label="Hide suggested prompts"
        onPointerDown={(event) => event.preventDefault()}
        onClick={onDismiss}
      >
        <XIcon />
      </Button>
    </div>
  );
}
