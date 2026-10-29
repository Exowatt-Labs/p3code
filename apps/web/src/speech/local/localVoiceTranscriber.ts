import type { ExowattLocalVoiceModel } from "@t3tools/contracts/settings";
import {
  throwIfVoiceTranscriptionAborted,
  VoiceTranscriptionError,
} from "@t3tools/client-runtime/voice-input";

import { decodeMonoPcmWav } from "../pcmWav";
import { localTranscriptionClient } from "./localTranscriptionClient";

/**
 * Decodes the already-recorded WAV and runs it through the local worker.
 * Mirrors the Apple binding's cancellation shape: check before starting (the
 * inference call itself cannot be interrupted once started), then again
 * before resolving, so a cancellation that lands mid-transcription still
 * settles as `"cancelled"` instead of handing back a stale transcript.
 */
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
    throw new VoiceTranscriptionError("transcription-failed", "Could not read the recorded audio.", {
      cause: error,
    });
  }
  throwIfVoiceTranscriptionAborted(signal);

  try {
    const text = await localTranscriptionClient.transcribe(modelId, sampleRate, samples);
    throwIfVoiceTranscriptionAborted(signal);
    return text;
  } catch (error) {
    throwIfVoiceTranscriptionAborted(signal);
    if (error instanceof VoiceTranscriptionError) throw error;
    throw new VoiceTranscriptionError(
      "transcription-failed",
      "Local transcription failed. Try again, or switch back to cloud dictation in Settings \u203a Dictation.",
      { cause: error },
    );
  }
}
