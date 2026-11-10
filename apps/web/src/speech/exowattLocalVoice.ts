// Exowatt: on the desktop app, voice input defaults to this machine's own environment and
// suggests it when the choice points elsewhere but this Mac can run Phonon-2 on-device.
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import { getEnvironmentSpeechModels } from "@t3tools/client-runtime/voice-input";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { PHONON_SPEECH_MODEL_ID } from "@t3tools/shared/exowatt";
import * as Option from "effect/Option";
import { useEffect, useState } from "react";

import { isElectron } from "../env";
import { useEnvironment, usePrimaryEnvironmentId } from "../state/environments";
import { useEnvironmentScope, usePreparedConnection } from "../state/session";
import { runEnvironmentSpeech } from "./runEnvironmentSpeech";
import { chooseAudioDestination } from "./voiceConsent";

/** The desktop app's own environment when it can transcribe, else null. */
function useLocalSpeechEnvironment() {
  const primaryId = usePrimaryEnvironmentId();
  const primary = useEnvironment(isElectron ? primaryId : null);
  const canDictate = useEnvironmentScope(primaryId, AuthOrchestrationOperateScope);
  const connection = Option.getOrNull(usePreparedConnection(isElectron ? primaryId : null));
  const supported = primary?.serverConfig?.environment.capabilities.voiceTranscription === true;
  return isElectron && primaryId && supported && canDictate ? { primaryId, connection } : null;
}

/**
 * Upstream records a destination only on an explicit pick. On the desktop app the first-run
 * default is the app's own environment: its server runs on this device, so microphone audio
 * never leaves the machine and the consent upstream protects is not widened. Any saved choice,
 * including Off, is left alone.
 */
export function useExowattLocalVoiceDefault(firstRun: boolean) {
  const local = useLocalSpeechEnvironment();
  const environmentId = firstRun ? (local?.primaryId ?? null) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the one-time first-run destination in the per-device voice choice store
  useEffect(() => {
    if (environmentId) chooseAudioDestination({ kind: "environment", environmentId });
  }, [environmentId]);
}

/** Whether this Mac's environment offers Phonon-2, for a destination that is not this Mac. */
export function useExowattLocalPhononSuggestion(destinationEnvironmentId: EnvironmentId | null) {
  const local = useLocalSpeechEnvironment();
  const connection =
    local && destinationEnvironmentId !== null && destinationEnvironmentId !== local.primaryId
      ? local.connection
      : null;
  const [checked, setChecked] = useState<{
    readonly connection: PreparedConnection;
    readonly available: boolean;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks this Mac's environment for its speech catalog while a remote destination is chosen
  useEffect(() => {
    if (!connection) return;
    let cancelled = false;
    runEnvironmentSpeech(getEnvironmentSpeechModels(connection))
      .then(({ models }) => {
        if (!cancelled)
          setChecked({
            connection,
            available: models.some((model) => model.id === PHONON_SPEECH_MODEL_ID),
          });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [connection]);
  if (!local || !connection || checked?.connection !== connection || !checked.available)
    return null;
  return {
    useThisMac: () =>
      chooseAudioDestination({ kind: "environment", environmentId: local.primaryId }),
  };
}
