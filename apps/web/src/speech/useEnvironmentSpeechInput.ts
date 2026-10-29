import type { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import {
  VoiceInputController,
  voiceInputBlocksSubmission,
  type VoiceDraftSnapshot,
  type VoiceInputState,
} from "@t3tools/client-runtime/voice-input";
import { useClientSettings } from "../hooks/useSettings";
import { usePreparedConnection } from "../state/session";
import { createBrowserVoiceInputPlatform } from "./browserVoiceInput";
import { localModelStatusStore } from "./local/localModelStatusStore";
import { resolveLocalVoiceModel } from "./local/phononTranscription";

const INITIAL_STATE: VoiceInputState = { phase: "idle", error: null, errorAction: null };

type DraftInput = {
  readonly text: string;
  readonly selection: { readonly start: number; readonly end: number };
};

type HookInput = {
  readonly environmentId: EnvironmentId;
  readonly ownerKey: string;
  readonly draftText: string;
  readonly readDraft: () => DraftInput;
  readonly commitDraft: (
    text: string,
    selection: { readonly start: number; readonly end: number },
  ) => void;
};

export function useEnvironmentSpeechInput(input: HookInput) {
  const prepared = Option.getOrNull(usePreparedConnection(input.environmentId));
  const engine = useClientSettings((settings) => settings["exowatt.voiceTranscriptionEngine"]);
  const localModelId = useClientSettings((settings) =>
    resolveLocalVoiceModel(settings["exowatt.localVoiceModel"]),
  );
  const livePreviewEnabled = useClientSettings((settings) => settings["exowatt.voiceLivePreview"]);
  const latestVoiceSettingsRef = useRef({ engine, localModelId, livePreviewEnabled });
  const [controllerState, setControllerState] = useState({
    prepared,
    value: INITIAL_STATE,
  });
  const state: VoiceInputState =
    controllerState.prepared === prepared ? controllerState.value : INITIAL_STATE;
  const [level, setLevel] = useState(0);
  const controllerRef = useRef<VoiceInputController | null>(null);
  const latestInputRef = useRef(input);
  const revisionRef = useRef({
    ownerKey: input.ownerKey,
    text: input.draftText,
    revision: 0,
  });

  // oxlint-disable-next-line t3code/react-effect-budget -- the recorder's callbacks read the latest draft
  useLayoutEffect(() => {
    latestInputRef.current = input;
    latestVoiceSettingsRef.current = { engine, localModelId, livePreviewEnabled };
    const revision = revisionRef.current;
    if (revision.ownerKey !== input.ownerKey || revision.text !== input.draftText) {
      revisionRef.current = {
        ownerKey: input.ownerKey,
        text: input.draftText,
        revision: revision.revision + 1,
      };
    }
  }, [input, engine, localModelId, livePreviewEnabled]);

  // oxlint-disable-next-line t3code/react-effect-budget -- syncs the local-model status store (outside React) with the local-engine setting
  useEffect(() => {
    if (engine === "local") void localModelStatusStore.refresh(localModelId);
  }, [engine, localModelId]);

  // oxlint-disable-next-line t3code/react-effect-budget -- owns the microphone controller for the connection
  useEffect(() => {
    if (!prepared || typeof navigator === "undefined") return;
    let disposed = false;
    let controller: VoiceInputController;
    const platform = createBrowserVoiceInputPlatform({
      prepared,
      getMicrophoneId: () => undefined,
      getVoiceTranscriptionEngine: () => latestVoiceSettingsRef.current.engine,
      getLocalVoiceModelId: () => latestVoiceSettingsRef.current.localModelId,
      getVoiceLivePreviewEnabled: () => latestVoiceSettingsRef.current.livePreviewEnabled,
      onLevel: setLevel,
      onPartial: (text) => controller.setPartialText(text),
      onDurationLimit: () => void controller.stop(),
      onError: (message) => {
        if (!disposed) void controller.interruptRecording(message);
      },
    });

    const readDraft = (): VoiceDraftSnapshot => {
      const current = latestInputRef.current;
      const draft = current.readDraft();
      if (
        revisionRef.current.ownerKey !== current.ownerKey ||
        revisionRef.current.text !== draft.text
      ) {
        revisionRef.current = {
          ownerKey: current.ownerKey,
          text: draft.text,
          revision: revisionRef.current.revision + 1,
        };
      }
      return {
        ownerKey: latestInputRef.current.ownerKey,
        text: draft.text,
        selection: draft.selection,
        revision: revisionRef.current.revision,
      };
    };

    controller = new VoiceInputController({
      recorder: platform.recorder,
      getTranscriber: () => platform.transcriber,
      requestPermission: platform.requestPermission,
      configureRecording: async () => undefined,
      releaseRecording: async () => platform.cancelRecording(),
      deleteRecording: platform.deleteRecording,
      readDraft,
      commitDraft: (text, selection) => latestInputRef.current.commitDraft(text, selection),
      onStateChange: (next) => {
        if (!disposed) {
          setControllerState({ prepared, value: next });
          if (next.phase !== "recording") setLevel(0);
          if (next.phase === "idle" || next.phase === "error") void platform.cancelRecording();
        }
      },
    });
    controllerRef.current = controller;
    return () => {
      disposed = true;
      controller.dispose();
      if (controllerRef.current === controller) controllerRef.current = null;
      void platform.cancelRecording();
    };
  }, [prepared]);

  const available =
    prepared !== null &&
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof AudioContext !== "undefined" &&
    typeof AudioWorkletNode !== "undefined";

  const previousOwnerRef = useRef(input.ownerKey);
  // oxlint-disable-next-line t3code/react-effect-budget -- a live recording must drop a changed draft owner
  useLayoutEffect(() => {
    if (previousOwnerRef.current === input.ownerKey) return;
    previousOwnerRef.current = input.ownerKey;
    controllerRef.current?.ownerChanged();
  }, [input.ownerKey]);

  const start = () => {
    if (available) void controllerRef.current?.start();
  };
  const stop = () => controllerRef.current?.stop() ?? Promise.resolve();
  const cancel = () => controllerRef.current?.cancel();

  return {
    available,
    state,
    level,
    blocksSubmission: voiceInputBlocksSubmission(state),
    freezesEditor: voiceInputBlocksSubmission(state),
    start,
    stop,
    cancel,
  };
}
