import type {
  ExowattLocalVoiceModel,
  ExowattVoiceTranscriptionEngine,
} from "@t3tools/contracts/settings";

import { useEffect } from "react";

import { useClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { LOCAL_VOICE_MODELS, localVoiceModelDefinition } from "../../speech/local/models";
import {
  localModelStatusStore,
  useLocalVoiceModelStatus,
} from "../../speech/local/localModelStatusStore";
import { isPhononAvailable, resolveLocalVoiceModel } from "../../speech/local/phononTranscription";
import { progressPercent } from "../../speech/local/progressAggregator";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { searchableSetting } from "../settings/settingsSearch";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";

/*
 * Exowatt: Settings › General › Dictation. See docs/internals/voice-input.md
 * ("Desktop and web: cloud or local transcription (P3)") for the design this
 * implements. Engine and model are per-device client settings: dictation runs
 * entirely in this browser/desktop install, so there is nothing to sync.
 */

const ENGINE_LABELS: Record<ExowattVoiceTranscriptionEngine, string> = {
  cloud: "Cloud (Exowatt gateway)",
  local: "Local (on this device)",
};

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  return `${Math.round(mb)} MB`;
}

function modelStatusLabel(
  modelId: ExowattLocalVoiceModel,
  status: ReturnType<typeof useLocalVoiceModelStatus>,
): string {
  const definition = localVoiceModelDefinition(modelId);
  switch (status.kind) {
    case "ready":
      return `Ready (${formatBytes(status.sizeBytes)})`;
    case "downloading": {
      if (status.progress.phase === "preparing") {
        return "Preparing for the Neural Engine (one time, about a minute)";
      }
      const total = status.progress.total > 0 ? status.progress.total : definition.approxSizeBytes;
      const percent = total > 0 ? Math.round((status.progress.downloaded / total) * 100) : 0;
      return `Downloading ${percent}%`;
    }
    case "deleting":
      return "Deleting\u2026";
    case "checking":
      return "Checking\u2026";
    case "error":
      return status.message;
    case "not-downloaded":
    case "unknown":
    default:
      return "Not downloaded";
  }
}

function LocalModelRow({ modelId }: { readonly modelId: ExowattLocalVoiceModel }) {
  const definition = localVoiceModelDefinition(modelId);
  const status = useLocalVoiceModelStatus(modelId);

  // oxlint-disable-next-line t3code/react-effect-budget -- synchronizes with Cache Storage, outside React
  useEffect(() => {
    if (status.kind === "unknown") void localModelStatusStore.refresh(modelId);
  }, [modelId, status.kind]);

  const isBusy =
    status.kind === "downloading" || status.kind === "deleting" || status.kind === "checking";
  const isReady = status.kind === "ready";
  const isDownloading = status.kind === "downloading";
  const canCancel =
    isDownloading && definition.runtime === "desktop-ane" && status.progress.phase !== "preparing";
  // No cancel action: transformers.js' `pipeline()` load has no abort signal
  // to hook into, so cancelling mid-download would mean either leaking the
  // in-flight fetch/parse work or tearing down the worker and losing whatever
  // bytes already landed in Cache Storage. Not cheap enough to add here.
  const percent = isDownloading ? progressPercent(status.progress) : 0;

  return (
    <SettingsRow
      {...searchableSetting("dictation-model")}
      title={definition.label}
      description={`${definition.runsOn ? `${definition.runsOn} \u00b7 ` : ""}${definition.language} \u00b7 ${definition.license} \u00b7 ~${formatBytes(
        definition.approxSizeBytes,
      )} \u00b7 ${modelStatusLabel(modelId, status)}`}
      control={
        isReady ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => void localModelStatusStore.delete(modelId)}
            disabled={isBusy}
          >
            Delete
          </Button>
        ) : canCancel ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => void localModelStatusStore.cancelDownload(modelId)}
          >
            Cancel
          </Button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            onClick={() => void localModelStatusStore.download(modelId)}
            disabled={isBusy}
          >
            {isDownloading
              ? status.progress.phase === "preparing"
                ? "Preparing\u2026"
                : "Downloading\u2026"
              : `Download (\u2248${formatBytes(definition.approxSizeBytes)})`}
          </Button>
        )
      }
    >
      {isDownloading ? (
        <div
          role="progressbar"
          aria-label={`Downloading ${definition.label}`}
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
          className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
        >
          <div
            className="h-full rounded-full bg-primary transition-[width]"
            style={{ width: `${String(percent)}%` }}
          />
        </div>
      ) : null}
    </SettingsRow>
  );
}

export function ExowattDictationSection() {
  const engine = useClientSettings((settings) => settings["exowatt.voiceTranscriptionEngine"]);
  const localModelId = useClientSettings((settings) =>
    resolveLocalVoiceModel(settings["exowatt.localVoiceModel"]),
  );
  const livePreviewEnabled = useClientSettings((settings) => settings["exowatt.voiceLivePreview"]);

  return (
    <SettingsSection id="dictation" title="Dictation">
      <SettingsRow
        {...searchableSetting("dictation-engine")}
        title="Dictation"
        description="Choose where voice recordings are transcribed. Local transcription needs a one-time model download (started from the model row below) and keeps working offline; dictation keeps using cloud until that download finishes."
        control={
          <Select
            value={engine}
            onValueChange={(value) => {
              if (value === "cloud" || value === "local") {
                updateClientSettings({ "exowatt.voiceTranscriptionEngine": value });
              }
            }}
          >
            <SelectTrigger size="sm" className="w-full sm:w-64" aria-label="Dictation engine">
              <SelectValue>{ENGINE_LABELS[engine]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem hideIndicator value="cloud">
                {ENGINE_LABELS.cloud}
              </SelectItem>
              <SelectItem hideIndicator value="local">
                {ENGINE_LABELS.local}
              </SelectItem>
            </SelectPopup>
          </Select>
        }
      />

      {engine === "local" ? (
        <SettingsRow
          title="Local model"
          description="Switch which on-device model local dictation uses."
          control={
            <Select
              value={localModelId}
              onValueChange={(value) => {
                if (value && value in LOCAL_VOICE_MODELS) {
                  updateClientSettings({
                    "exowatt.localVoiceModel": value as ExowattLocalVoiceModel,
                  });
                }
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-full sm:w-64"
                aria-label="Local dictation model"
              >
                <SelectValue>{localVoiceModelDefinition(localModelId).label}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {Object.values(LOCAL_VOICE_MODELS)
                  .filter((model) => model.runtime !== "desktop-ane" || isPhononAvailable())
                  .map((model) => (
                    <SelectItem hideIndicator key={model.id} value={model.id}>
                      {model.label}
                    </SelectItem>
                  ))}
              </SelectPopup>
            </Select>
          }
        />
      ) : null}

      {engine === "local" ? <LocalModelRow modelId={localModelId} /> : null}

      {engine === "local" ? (
        <SettingsRow
          {...searchableSetting("dictation-live-preview")}
          title="Show text while speaking"
          description="Preview a provisional transcript in the recording pill while you talk. The final transcript always replaces it on stop; the draft is never touched until then."
          control={
            <Switch
              checked={livePreviewEnabled}
              onCheckedChange={(checked) =>
                updateClientSettings({ "exowatt.voiceLivePreview": Boolean(checked) })
              }
              aria-label="Show text while speaking during local dictation"
            />
          }
        />
      ) : null}
    </SettingsSection>
  );
}
