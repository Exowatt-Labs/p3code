import { resolveSubagentMetadata } from "@t3tools/client-runtime/state/subagent-display";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { BotIcon } from "lucide-react";

import { deriveProviderInstanceEntries } from "../../providerInstances";
import { useEnvironmentProviders } from "../../state/environments";
import { useQuietThreadShell } from "../../state/entities";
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
  if (shell === null) return null;
  const agent = deriveProviderInstanceEntries(providers).find(
    (entry) => entry.instanceId === shell.providerInstanceId,
  );
  const { modelLabel } = resolveSubagentMetadata({
    model: shell.modelSelection.model,
    provider: agent?.snapshot,
  });
  return (
    <div className="flex min-w-0 items-center gap-2.5 rounded-xl border border-border/70 bg-foreground/[0.025] p-2 dark:bg-white/[0.035]">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-background ring-1 ring-border">
        {agent ? (
          <ProviderInstanceIcon
            driverKind={agent.driverKind}
            displayName={agent.displayName}
            accentColor={agent.accentColor}
            acpRegistryAgentId={agent.acpRegistryAgentId}
            acpRegistryIconUrl={agent.acpRegistryIconUrl}
            iconClassName="size-4.5"
          />
        ) : (
          <BotIcon aria-hidden className="size-4.5 text-muted-foreground" />
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm leading-5 font-semibold text-foreground">
          {shell.title}
        </span>
        {/* Titles run long, so the project shares the model's line instead of the title's. */}
        <span className="truncate text-xs leading-4 text-muted-foreground">
          {[modelLabel, projectTitle].filter(Boolean).join(" · ")}
        </span>
      </span>
    </div>
  );
}
