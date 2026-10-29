# Voice input

Transcription edits a composer draft. It does not submit an agent turn. Audio is
temporary client input, and only normal message submission sends the resulting
text. The current implementation transcribes locally on supported iOS devices;
environment-backed transcription is not implemented.

The [shared controller](../../packages/client-runtime/src/voice-input/controller.ts)
owns the operation while the client supplies capture and transcription. Preparation
binds the transcriber and resolved locale for the whole recording. Draft ownership,
text, and revision are captured before recording and checked before insertion, so
a late transcript cannot overwrite a draft that was edited or replaced.

Cancellation invalidates a result immediately, but resources stay owned until the
underlying work settles. Apple's native transcription call cannot be interrupted
once started. Releasing the session or deleting its recording when the abort signal
fires would race that work. The [transcription contract](../../packages/client-runtime/src/voice-input/transcription.ts)
therefore requires implementations to settle only after their work has stopped;
the [Apple binding](../../apps/mobile/src/native/voiceTranscription.ios.ts) checks
cancellation between native calls and discards late results.

## Desktop and web: cloud or local transcription (P3)

P3's composer dictation records 16 kHz mono WAV in the web client. By default
the thread's environment transcribes it through the Exowatt LLM gateway
(`/api/voice/transcribe`, see `docs/internals/exowatt-delta.md`). That route
depends on one provider model; when it fails (since 2026-10-27 the gateway's
Voxtral route rejects audio provider-side) the composer shows the server's
message and dictation is unavailable.

**Local transcription** is an opt-in alternative that runs entirely in the
client, so it works with no gateway, on remote environments and offline.

- **Engine.** `@huggingface/transformers` (ONNX Runtime Web) in a dedicated Web
  Worker, WebGPU first with a fresh WASM pipeline as fallback. Renderer-side
  rather than a native server addon: the audio is already in the client, nothing
  platform-specific ships, and the same code serves desktop and browsers.
  Mobile keeps its on-device iOS path.
- **Model.** Default `onnx-community/moonshine-base-ONNX` (61M params, MIT,
  English, ~154 MB as fp32 encoder + q4 merged decoder; Open ASR English WER
  ≈10%). Optional higher-quality, multilingual
  `onnx-community/whisper-large-v3-turbo` (809M, MIT, ~560 MB q4f16, WER ≈7.8%).
  Parakeet TDT and Canary score better but have no verified transformers.js
  pipeline and are CC-BY-4.0 with ~0.7 GB downloads; Kyutai STT and Moonshine
  Streaming have no verified browser runtime yet. Revisit when they do.
- **Nothing ships in the release.** Model weights download on demand from
  Hugging Face when the user clicks the model row's Download button, with size and
  progress shown, and are cached in the app's own browser storage (Cache Storage
  under the Electron user-data directory). Settings can delete them. The ONNX
  Runtime WASM files are bundled as lazily loaded assets (no CDN at runtime);
  they load only when local transcription is used.
- **Settings.** Client (per-device) settings `exowatt.voiceTranscriptionEngine`
  (`cloud` default, `local`) and `exowatt.localVoiceModel`. Choosing `local`
  does **not** start a download by itself; the model row's own Download button
  (labelled with its approximate size) does, and dictation keeps using cloud
  until that model reports `ready`.
- **Integration.** The engine is just another `VoiceTranscriber` behind the
  shared controller, so draft ownership, cancellation and error surfacing are
  unchanged. Local inference cannot be interrupted once started (same
  constraint as the Apple binding above): cancellation only discards the
  worker's result when it eventually settles, it never aborts the in-flight
  `transcribe()` call or terminates the worker mid-inference. The worker is
  reused across recordings, with one pipeline per model kept resident (loading
  a different model disposes the previous one).
- **Streaming (follow-up).** Live text uses pseudo-streaming: every ~1 s the
  worker re-transcribes the last few seconds (VAD-trimmed), shows the newest
  result as provisional, and commits it at a pause or on stop. The current
  implementation is non-streaming only (one `transcribe` request per
  recording); the worker protocol's `transcribe` message and one-pipeline-per-model
  reuse are the seam a streaming mode would extend, not replace.
- **Settings location.** Lives in Settings › General › Dictation (not a
  dedicated top-level page), next to the other composer rows, since it is one
  more composer behavior rather than a new settings surface.
- **Status storage.** Model readiness is tracked in a small in-memory
  `LocalModelStatusStore` (one entry per model id, `useSyncExternalStore` for
  React), backed by Cache Storage for what is downloaded. Cache Storage having
  _some_ entries for a model only means a download started, not that it
  finished, so the store also requires a `p3.localVoiceModel.ready.<modelId>`
  `localStorage` marker - written only once `download()` fully resolves,
  cleared on delete - before reporting a model `ready`; a fresh session
  re-checks both on the status store's first refresh (recording start, or
  Settings opening the model row) rather than trusting Cache Storage alone.
