import type { ExowattLocalVoiceModel } from "@t3tools/contracts/settings";
import {
  throwIfVoiceTranscriptionAborted,
  VoiceTranscriptionError,
} from "@t3tools/client-runtime/voice-input";

import { decodeMonoPcmWav } from "../pcmWav";
import { localTranscriptionClient } from "./localTranscriptionClient";
import { localVoiceModelDefinition } from "./models";
import type { PartialTranscriptionEngine } from "./partialTranscriptionScheduler";
import {
  createPhononPartialTranscriptionEngine,
  PHONON_MODEL_ID,
  transcribePcmWithPhonon,
} from "./phononTranscription";

/** The live-preview engine for a local model: the desktop helper for Phonon-2, the transformers.js worker otherwise. */
export function partialTranscriptionEngineFor(
  modelId: ExowattLocalVoiceModel,
): PartialTranscriptionEngine {
  const { expectedPassLatencyMs } = localVoiceModelDefinition(modelId);
  if (modelId === PHONON_MODEL_ID) {
    return createPhononPartialTranscriptionEngine(expectedPassLatencyMs);
  }
  return {
    transcribe: (samples) => localTranscriptionClient.transcribe(modelId, 16_000, samples),
  };
}

// Checks cancellation before starting and before resolving (the inference
// call itself cannot be interrupted once started), mirroring the Apple
// binding, so a late cancellation never hands back a stale transcript.
export async function transcribeSamplesLocally(
  modelId: ExowattLocalVoiceModel,
  sampleRate: number,
  samples: Float32Array,
  signal: AbortSignal,
): Promise<string> {
  throwIfVoiceTranscriptionAborted(signal);
  if (modelId === PHONON_MODEL_ID) {
    // The recorder always writes 16 kHz mono, which is what Phonon-2 takes.
    if (sampleRate !== 16_000) {
      throw new VoiceTranscriptionError("transcription-failed", "Phonon-2 needs 16 kHz audio.");
    }
    return transcribePcmWithPhonon(samples, signal);
  }
  try {
    const text = await localTranscriptionClient.transcribe(modelId, sampleRate, samples);
    throwIfVoiceTranscriptionAborted(signal);
    return text;
  } catch (error) {
    throwIfVoiceTranscriptionAborted(signal);
    if (error instanceof VoiceTranscriptionError) throw error;
    throw new VoiceTranscriptionError(
      "transcription-failed",
      "Local transcription failed. Try again, or switch back to cloud dictation in Settings \u203a General \u203a Dictation.",
      { cause: error },
    );
  }
}

/** Decodes the WAV, then delegates to {@link transcribeSamplesLocally}. The whole-recording path used by the final (non-streaming) transcription. */
export async function transcribeWavLocally(
  modelId: ExowattLocalVoiceModel,
  wav: Uint8Array,
  signal: AbortSignal,
): Promise<string> {
  throwIfVoiceTranscriptionAborted(signal);

  let sampleRate: number;
  let samples: Float32Array;
  try {
    ({ sampleRate, samples } = decodeMonoPcmWav(wav));
  } catch (error) {
    throw new VoiceTranscriptionError(
      "transcription-failed",
      "Could not read the recorded audio.",
      {
        cause: error,
      },
    );
  }
  return transcribeSamplesLocally(modelId, sampleRate, samples, signal);
}
