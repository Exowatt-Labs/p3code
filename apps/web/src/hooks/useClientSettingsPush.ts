import { useAtomValue } from "@effect/atom-react";
import type { ClientSettingsPatch } from "@t3tools/contracts";
import { useEffect } from "react";

import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { primaryServerSettingsAtom } from "../state/server";
import { useClientSettingsHydrated, useUpdateClientSettings } from "./useSettings";

/**
 * Scoped per environment like the default theme: each environment's push is
 * its own act, so hopping between primary environments neither replays one
 * environment's push over the user's picks nor swallows another's.
 */
const APPLIED_CLIENT_SETTINGS_PUSH_STORAGE_PREFIX = "t3code:client-settings-push-applied:v1:";

/**
 * The push generation to apply, or null to leave this client alone. Pure so
 * the rule -- apply once per push, never replay one already applied, wait for
 * the client's own settings to load first -- can be tested without a renderer.
 */
export function clientSettingsPushToApply(input: {
  readonly environmentId: string | null;
  readonly setAt: string;
  readonly patch: ClientSettingsPatch;
  readonly appliedGeneration: string | null;
  readonly hydrated: boolean;
}): string | null {
  if (input.environmentId === null || input.setAt.length === 0) return null;
  if (Object.keys(input.patch).length === 0) return null;
  if (input.appliedGeneration === input.setAt) return null;
  // Applying before hydration would merge the patch into the schema defaults
  // and then persist that, wiping every preference this client had saved.
  if (!input.hydrated) return null;
  return input.setAt;
}

function readAppliedGeneration(storageKey: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(storageKey);
  } catch {
    return null;
  }
}

function writeAppliedGeneration(storageKey: string, generation: string): void {
  try {
    window.localStorage.setItem(storageKey, generation);
  } catch {
    // Unrecordable means the next config event applies again; harmless.
  }
}

/**
 * Applies the environment's client-settings push (`client_settings_apply`
 * over MCP). Each push changes this client once -- live when connected, on the
 * next connect otherwise -- and then steps aside: a preference the user picks
 * afterwards wins until the environment pushes again.
 */
export function useClientSettingsPushAdoption(): void {
  const environmentId = useAtomValue(primaryEnvironmentIdAtom);
  const { exowattClientSettingsPush } = useAtomValue(primaryServerSettingsAtom);
  const hydrated = useClientSettingsHydrated();
  const updateClientSettings = useUpdateClientSettings();

  useEffect(() => {
    if (typeof window === "undefined" || environmentId === null) return;
    const storageKey = `${APPLIED_CLIENT_SETTINGS_PUSH_STORAGE_PREFIX}${environmentId}`;
    const generation = clientSettingsPushToApply({
      environmentId,
      setAt: exowattClientSettingsPush.setAt,
      patch: exowattClientSettingsPush.patch,
      appliedGeneration: readAppliedGeneration(storageKey),
      hydrated,
    });
    if (generation === null) return;
    updateClientSettings(exowattClientSettingsPush.patch);
    writeAppliedGeneration(storageKey, generation);
  }, [environmentId, exowattClientSettingsPush, hydrated, updateClientSettings]);
}
