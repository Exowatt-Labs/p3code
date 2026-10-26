import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  createRuntimeCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { transcribeEnvironmentWav } from "@t3tools/client-runtime/state/exowatt-voice-transcription";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";

export type VoiceTranscriptionHttp = (
  prepared: PreparedConnection,
  wav: Uint8Array,
  signal: AbortSignal,
) => Promise<{ readonly text: string; readonly locale?: string }>;

const transcribeVoiceCommand = createRuntimeCommand(connectionAtomRuntime, {
  label: "voice:transcribe",
  execute: (input: {
    readonly prepared: PreparedConnection;
    readonly wav: Uint8Array;
    readonly signal: AbortSignal;
  }) => transcribeEnvironmentWav(input),
});

const liveTranscribeVoiceWav: VoiceTranscriptionHttp = async (prepared, wav, signal) => {
  const result = await runAtomCommand(
    appAtomRegistry,
    transcribeVoiceCommand,
    { prepared, wav, signal },
    { reportFailure: false },
  );
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  return { text: result.value };
};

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
