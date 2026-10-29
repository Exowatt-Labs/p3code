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
- **Streaming.** Implemented as pseudo-streaming, not true token streaming:
  while recording with the local engine and the chosen model ready, the
  [scheduler](../../apps/web/src/speech/local/partialTranscriptionScheduler.ts)
  re-transcribes the tail of the captured PCM roughly every second (default
  `baseIntervalMs`) and reports the newest result through `onPartial`, shown
  as provisional text in the composer's recording pill. The draft is never
  touched; a pause or stop still runs the existing commit path unchanged.
  - **Window and commit.** The window starts at a committed offset (0 until a
    pause) and runs to "now". Once that span would exceed `windowSeconds`
    (default 20s), passes send only the most recent `windowSeconds` of audio
    (a rolling window) so each pass stays within Moonshine's practical
    per-call length. A pause (a near-silent gap since the last pass, via a
    plain RMS energy gate, no VAD model) folds the most recent pass's result
    into a committed prefix and restarts the window from there, so a long
    utterance accumulates stable text instead of resending it forever.
  - **Final transcript.** On stop, `recorder.stop()` awaits the scheduler
    before the final pass, so only one local inference is ever in flight end
    to end. If a prefix was committed, the final transcript is that prefix
    plus one more pass over just the uncommitted tail (not a second
    full-recording pass); otherwise it is the existing single full-audio
    `transcribe()` call, unchanged from the non-streaming path.
  - **Concurrency and backoff.** At most one partial inference is ever in
    flight; a tick that fires mid-pass is dropped outright rather than
    queued. A pass slower than the current interval doubles it, capped at
    `maxIntervalMs` (default 4s); two consecutive passes slower than that cap
    give up partials for the rest of that recording (the final pass still
    runs as normal).
  - **Engine-agnostic seam.** The scheduler depends only on
    `PartialTranscriptionEngine` (`transcribe(pcm): Promise<string>`, plus an
    optional latency hint) and a small clock interface, not on the
    transformers.js worker client directly. Today's only implementation
    routes through the existing local-dictation worker; a future native
    engine (e.g. an Apple Neural Engine helper) plugs in behind the same seam
    with no scheduler changes.
  - **Setting.** `exowatt.voiceLivePreview` (Settings › General › Dictation,
    "Show text while speaking", default on, visible only when Local is
    selected) gates the whole scheduler; off, local dictation behaves exactly
    like the non-streaming path above. Cloud dictation is unaffected.
  - **Controller.** `VoiceInputState` carries an optional `partialText`,
    settable only while `phase` is `"recording"` via
    `VoiceInputController.setPartialText()`. Left `undefined` everywhere
    else, so every existing state comparison (`toEqual`) and mobile (which
    never calls it) are unaffected.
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
