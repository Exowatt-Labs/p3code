import { resolveSubagentMetadata } from "@t3tools/client-runtime/state/subagent-display";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { deriveProviderInstanceEntries } from "../../providerInstances";
import { useEnvironmentProviders } from "../../state/environments";
import { useQuietThreadShell } from "../../state/entities";
import { ExowattThreadGlyph, useExowattThreadIconName } from "../exowatt/ExowattThreadIcon";
import { splitLeadingEmoji } from "../exowatt/exowattTitleEmoji";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

/** The thread's agent, like a contact card: what it works on, where, and on which model. */
export function ThreadDetailsAgentHeader({
  threadRef,
  projectTitle,
}: {
  threadRef: ScopedThreadRef;
  projectTitle: string | undefined;
}) {
  const shell = useQuietThreadShell(threadRef);
  const providers = useEnvironmentProviders().get(threadRef.environmentId) ?? [];
  const icon = useExowattThreadIconName(
    threadRef.environmentId,
    threadRef.threadId,
    shell?.title ?? "",
  );
  if (shell === null) return null;
  const agent = deriveProviderInstanceEntries(providers).find(
    (entry) => entry.instanceId === shell.providerInstanceId,
  );
  const { modelLabel } = resolveSubagentMetadata({
    model: shell.modelSelection.model,
    provider: agent?.snapshot,
  });
  return (
    <div className="flex min-w-0 items-center gap-2.5 rounded-lg border border-border/70 bg-foreground/[0.025] p-2 dark:bg-white/[0.035]">
      {/* The same thread avatar as the chat header; the provider rides the model line. */}
      <span
        data-thread-avatar={icon}
        className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted/70 text-foreground/85 ring-1 ring-border/70 ring-inset"
      >
        <ExowattThreadGlyph icon={icon} title={shell.title} className="size-4 text-base" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm leading-5 font-semibold text-foreground">
          {splitLeadingEmoji(shell.title).rest}
        </span>
        {/* Titles run long, so the project shares the model's line instead of the title's. */}
        <span className="flex min-w-0 items-center gap-1 text-xs leading-4 text-muted-foreground">
          {agent ? (
            <ProviderInstanceIcon
              driverKind={agent.driverKind}
              displayName={agent.displayName}
              accentColor={agent.accentColor}
              acpRegistryAgentId={agent.acpRegistryAgentId}
              acpRegistryIconUrl={agent.acpRegistryIconUrl}
              iconClassName="size-3.5 text-muted-foreground"
              className="z-auto"
            />
          ) : null}
          <span className="truncate">{[modelLabel, projectTitle].filter(Boolean).join(" · ")}</span>
        </span>
      </span>
    </div>
  );
}
