import type {
  EnvironmentId,
  ModelSelection,
  ProjectId,
  ProviderInstanceId,
  ServerProvider,
} from "@t3tools/contracts";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { createModelSelection } from "@t3tools/shared/model";
import { useCallback, useMemo } from "react";

import { getCustomModelOptionsByInstance } from "../../modelSelection";
import {
  resolveDefaultProviderModelSelection,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderModelPicker } from "./ProviderModelPicker";

/**
 * The "Default model" control on the empty new-thread project card. Picking a
 * model writes the project's `defaultModelSelection` override on its
 * environment, the same record Settings › Projects edits, so the card, the
 * settings page and the next draft's initial model all agree.
 */
export function DraftHeroDefaultModelPicker({
  environmentId,
  projectId,
  settings,
  providers,
  providerEntries,
  selection,
  onOpenProviderSetup,
  onSaved,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly settings: UnifiedSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly providerEntries: ReadonlyArray<ProviderInstanceEntry>;
  /** The project's effective default (override or environment default). */
  readonly selection: ModelSelection | null | undefined;
  readonly onOpenProviderSetup?: ((instanceId: ProviderInstanceId) => void) | undefined;
  /** Runs once the override write succeeds, with the saved selection. */
  readonly onSaved?: ((selection: ModelSelection) => void) | undefined;
}) {
  const updateSettings = useAtomCommand(
    serverEnvironment.updateSettings,
    "project default model update",
  );
  const resolved = resolveDefaultProviderModelSelection(providers, selection);
  const modelOptions = useMemo(
    () =>
      getCustomModelOptionsByInstance(settings, providers, resolved?.instanceId, resolved?.model),
    [providers, resolved?.instanceId, resolved?.model, settings],
  );
  const setDefaultModel = useCallback(
    (instanceId: ProviderInstanceId, model: string) => {
      const next = createModelSelection(instanceId, model);
      void updateSettings({
        environmentId,
        input: {
          patch: {
            projectSettingsOverrides: {
              [projectId]: {
                ...settings.projectSettingsOverrides[projectId],
                defaultModelSelection: next,
              },
            },
          },
        },
      }).then((result) => {
        if (result._tag !== "Failure") onSaved?.(next);
      });
    },
    [environmentId, onSaved, projectId, settings.projectSettingsOverrides, updateSettings],
  );

  if (!resolved) {
    return <span className="text-muted-foreground/70">No providers available</span>;
  }
  return (
    <ProviderModelPicker
      activeInstanceId={resolved.instanceId}
      model={resolved.model}
      lockedProvider={null}
      instanceEntries={providerEntries}
      modelOptionsByInstance={modelOptions}
      triggerVariant="outline"
      // Flush with the card's other facts: no fixed cap, fill the cell.
      triggerClassName="-ml-2 h-7 min-h-7 w-[calc(100%+0.5rem)] max-w-none text-foreground/85 hover:text-foreground"
      triggerAriaLabel="Default model for this project"
      {...(onOpenProviderSetup ? { onOpenProviderSetup } : {})}
      onInstanceModelChange={setDefaultModel}
    />
  );
}
