import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { transcribeEnvironmentWav } from "@t3tools/client-runtime/state/voice-transcription";
import { runtime } from "../lib/runtime";

export type VoiceTranscriptionHttp = (
  prepared: PreparedConnection,
  wav: Uint8Array,
  signal: AbortSignal,
) => Promise<{ readonly text: string; readonly locale?: string }>;

const liveTranscribeVoiceWav: VoiceTranscriptionHttp = async (prepared, wav, signal) => ({
  text: await runtime.runPromise(transcribeEnvironmentWav({ prepared, wav, signal })),
});

let transcribeVoiceWavImpl: VoiceTranscriptionHttp = liveTranscribeVoiceWav;

export function transcribeVoiceWav(
  prepared: PreparedConnection,
  wav: Uint8Array,
  signal: AbortSignal,
): Promise<{ readonly text: string; readonly locale?: string }> {
  return transcribeVoiceWavImpl(prepared, wav, signal);
}

/** Test seam; passing no implementation restores the production client. */
export function setVoiceTranscriptionHttpForTests(implementation?: VoiceTranscriptionHttp): void {
  transcribeVoiceWavImpl = implementation ?? liveTranscribeVoiceWav;
}
