// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Owns the helper process, PCM hand-off files and per-request timers outside the Effect runtime, like native.ts.
// Exowatt: the phonon-coreml engine's loaded model. It satisfies the same shape as
// upstream's transcribe-cpp worker (`loadNativeSpeechModel`), so SpeechService
// prepares, unloads, transcribes and streams it unchanged. Phonon has no native
// streaming: a stream buffers its audio, previews a bounded tail (phononPreview.ts),
// and decodes the whole recording on finish. Long recordings are windowed by the helper.
// SpeechService corrects its text with a dictionary extended for it (phononVocabulary.ts).
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { loadNativeSpeechModel } from "../../native.ts";
import { type PhononTranscription } from "./PhononHelperProcess.ts";
import {
  joinPreviewText,
  PHONON_SAMPLE_RATE as SAMPLE_RATE,
  phononPreviewCommitPoint,
  PREVIEW_STEP_SAMPLES,
} from "./phononPreview.ts";

export type LoadedSpeechModel = Awaited<ReturnType<typeof loadNativeSpeechModel>>;

export interface PhononEngineHelper {
  readonly ready: Promise<unknown>;
  readonly isRunning: boolean;
  transcribePcmFile(pcmPath: string): Promise<PhononTranscription>;
  onExit(listener: (error: Error) => void): () => void;
  stop(): void;
}

/** 10 minutes of 16 kHz mono float32; SpeechService already caps requests at five. */
const PHONON_MAX_PCM_BYTES = 10 * 60 * SAMPLE_RATE * 4;
const MIN_TRANSCRIBE_TIMEOUT_MS = 30_000;
const STOP_GRACE_MS = 2_000;
const RESET_WAIT_MS = 1_000;

export async function loadPhononSpeechModel(input: {
  readonly modelDir: string;
  readonly signal: AbortSignal;
  readonly startHelper: (modelDir: string) => PhononEngineHelper;
}): Promise<LoadedSpeechModel> {
  const { modelDir, signal } = input;
  signal.throwIfAborted();
  // PCM hand-off files live inside the model folder so model removal takes them too.
  const tempDir = NodePath.join(modelDir, ".p3-pcm");
  // A crashed earlier helper can leave clips behind.
  await NodeFSP.rm(tempDir, { recursive: true, force: true });
  signal.throwIfAborted();
  const helper = input.startHelper(modelDir);
  const exited = new Promise<void>((resolve) => {
    if (!helper.isRunning) resolve();
    helper.onExit(() => resolve());
  });
  const stop = () => helper.stop();
  signal.addEventListener("abort", stop, { once: true });
  void exited.then(() => signal.removeEventListener("abort", stop));
  try {
    await helper.ready;
  } catch (error) {
    helper.stop();
    throw error;
  }

  let inFlight: Promise<unknown> | undefined;
  const decode = (pcm: Float32Array): Promise<string> => {
    const pending = decodeNow(pcm);
    inFlight = pending;
    return pending.finally(() => {
      if (inFlight === pending) inFlight = undefined;
    });
  };
  const decodeNow = async (pcm: Float32Array): Promise<string> => {
    if (pcm.length === 0) return "";
    if (pcm.byteLength > PHONON_MAX_PCM_BYTES)
      throw new Error("Phonon-2 recordings are limited to ten minutes.");
    await NodeFSP.mkdir(tempDir, { recursive: true, mode: 0o700 });
    const pcmPath = NodePath.join(tempDir, `${NodeCrypto.randomUUID()}.f32`);
    await NodeFSP.writeFile(pcmPath, new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), {
      mode: 0o600,
    });
    const timeoutMs = Math.max(MIN_TRANSCRIBE_TIMEOUT_MS, (3 * pcm.length * 1000) / SAMPLE_RATE);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return (
        await Promise.race([
          helper.transcribePcmFile(pcmPath),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              // A stuck helper would otherwise hold the speech slot forever.
              helper.stop();
              reject(new Error(`Phonon-2 transcription timed out after ${timeoutMs} ms.`));
            }, timeoutMs);
            timer.unref?.();
          }),
        ])
      ).text.trim();
    } finally {
      clearTimeout(timer);
      await NodeFSP.rm(pcmPath, { force: true });
    }
  };

  let chunks: Float32Array[] = [];
  let samples = 0;
  let previewedAt = 0;
  let revision = 0;
  // The preview's committed prefix: text for the audio before `committedAt`.
  let committedAt = 0;
  let committedText = "";
  // Bumped by clear(), so a preview still decoding for a cancelled stream drops its result.
  let generation = 0;
  /** The recorded audio from sample `from` to the end. */
  const recording = (from = 0) => {
    const pcm = new Float32Array(samples - from);
    let offset = -from;
    for (const chunk of chunks) {
      if (offset + chunk.length > 0)
        pcm.set(offset >= 0 ? chunk : chunk.subarray(-offset), Math.max(0, offset));
      offset += chunk.length;
    }
    return pcm;
  };
  const clear = () => {
    chunks = [];
    samples = previewedAt = revision = committedAt = 0;
    committedText = "";
    generation += 1;
  };

  return {
    backend: "Apple Neural Engine",
    languages: ["en"],
    supportsStreaming: false,
    supportsLongForm: true,
    supportsTranslation: false,
    supportsVocabulary: false,
    begin: async () => {
      clear();
    },
    feed: async (pcm: Float32Array) => {
      if ((samples + pcm.length) * 4 > PHONON_MAX_PCM_BYTES)
        throw new Error("Phonon-2 recordings are limited to ten minutes.");
      chunks.push(Float32Array.from(pcm));
      samples += pcm.length;
      revision += 1;
      if (samples - previewedAt < PREVIEW_STEP_SAMPLES) return { revision, text: null };
      previewedAt = samples;
      const current = generation;
      let tail = recording(committedAt);
      const commitPoint = phononPreviewCommitPoint(tail, 0, tail.length);
      if (commitPoint !== undefined) {
        const head = await decode(tail.subarray(0, commitPoint));
        if (current !== generation) return { revision, text: null };
        committedText = joinPreviewText(committedText, head);
        committedAt += commitPoint;
        tail = tail.subarray(commitPoint);
      }
      const tentative = await decode(tail);
      if (current !== generation) return { revision, text: null };
      return {
        revision,
        text: {
          committed: committedText && tentative ? `${committedText} ` : committedText,
          tentative,
        },
      };
    },
    finish: async () => {
      const pcm = recording();
      clear();
      return decode(pcm);
    },
    // A recording cancelled mid-preview must not leave a request whose deadline could stop the
    // helper during the next one; like the native worker, wait briefly, then let the caller drop it.
    reset: async () => {
      clear();
      const pending = inFlight;
      if (!pending) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          pending.catch(() => undefined),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () => reject(new Error("Phonon-2 stream reset timed out.")),
              RESET_WAIT_MS,
            );
            timer.unref?.();
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    // Silence filtering is not offered: the helper already cuts long audio at pauses.
    transcribe: async (pcm: Float32Array) => ({ text: await decode(pcm) }),
    dispose: async () => {
      helper.stop();
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        exited,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, STOP_GRACE_MS);
          timer.unref?.();
        }),
      ]);
      clearTimeout(timer);
    },
  };
}
