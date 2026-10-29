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
  pipeline; on Apple silicon Macs the desktop runs a Parakeet derivative
  natively instead (Phonon-2, below). Kyutai STT and Moonshine Streaming have
  no verified browser runtime yet. Revisit when they do.
- **Nothing ships in the release.** Model weights download on demand from
  Hugging Face when the user clicks the model row's Download button, with size and
  progress shown, and are cached in the app's own browser storage (Cache Storage
  under the Electron user-data directory). Settings can delete them. The ONNX
  Runtime WASM files are bundled as lazily loaded assets (no CDN at runtime);
  they load only when local transcription is used.
- **Settings.** Client (per-device) settings `exowatt.voiceTranscriptionEngine`
  (`cloud` default, `local`) and `exowatt.localVoiceModel` (default
  `phonon-2`, which clients that cannot run it resolve to `moonshine-base`
  through `resolveLocalVoiceModel`, so the stored value never needs a
  platform-specific default). Choosing `local`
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
  a different model disposes the previous one). `LocalVoicePipelineManager`
  also serializes a model's actual pipeline calls into a per-model queue, so a
  cancellation racing ahead of its own scheduler drain can never overlap two
  inferences on the same shared session. Whisper only processes ~30s per call;
  its model definition carries `chunk_length_s`/`stride_length_s` pipeline
  options so a longer recording's single full-audio pass isn't silently
  truncated (Moonshine has no such limit and gets no extra options).
- **Streaming.** Implemented as pseudo-streaming, not true token streaming:
  while recording with the local engine and the chosen model ready, the
  [scheduler](../../apps/web/src/speech/local/partialTranscriptionScheduler.ts)
  re-transcribes the tail of the captured PCM roughly every second (default
  `baseIntervalMs`) and reports the newest result through `onPartial`, shown
  as a provisional insertion in the composer itself, at the exact spot the
  final transcript will land (`resolveSpeechPreview`, the same spacing logic
  as the final commit's `resolveTranscriptCommit`), auto-scrolled so the
  newest words stay visible. **Partials are a preview only** — the draft is
  never touched; a pause or stop still runs the final commit path below,
  which does not depend on anything the preview showed.
  - **Final transcript rule.** The final transcript is always one full-audio
    pass for a recording at or under the engine's practical single-pass
    length (`LocalVoiceModelDefinition.streamingWindowSeconds`: 20s for
    Moonshine and Whisper; 60s for Phonon-2, whose helper windows long audio
    itself, so its limit is per-pass cost rather than correctness). Prefix+tail
    composition from the scheduler's committed prefix is used **only** for
    recordings longer than that, and only if a prefix was actually committed;
    a longer recording that never paused still falls back to one full-audio
    pass. If the audio after the committed prefix is itself silent, the tail
    pass is skipped and the committed text is returned as-is — gated on the
    loudest ~200ms frame in the tail, not its mean RMS, so a short quiet final
    word deep in a long pause is never averaged away and dropped. On stop,
    `recorder.stop()` awaits the scheduler before the final pass, so only one
    local inference is ever in flight end to end.
  - **Window and commit.** The window starts at a committed offset (0 until a
    pause) and runs to "now". Once that span would exceed `windowSeconds`,
    passes send only the most recent `windowSeconds` of audio (a rolling
    window) so each pass stays within the engine's practical per-call length.
    A pause folds the most recent pass's result into a committed prefix and
    restarts the window from there — but only when that pass actually covered
    every sample back to the current committed offset; a pass that only saw
    the rolling window's tail (because the uncommitted span had already grown
    past `windowSeconds`) is never committed, since doing so would silently
    drop the audio between the committed offset and that pass's own start.
    A "pause" itself is two separate RMS checks, no VAD model: the newest
    ~400ms of audio (not the mean since the last, possibly backed-off, pass —
    a long gap can mix real silence with speech elsewhere in it) must read as
    quiet, and separately the committed pass's own last ~250ms of audio must
    also have been quiet, so the commit boundary lands inside a real pause
    rather than an arbitrary rolling-window cut mid-utterance.
  - **Closing pass.** An ordinary pass is only ever dispatched because the
    newest-tail gate just read loud, so its own content always ends exactly
    at that loud instant and can never by itself satisfy the pause-boundary
    check above — left alone, a pause would never commit. Once the gate turns
    quiet with nothing committable, the scheduler runs one pass from the
    committed offset to now (a span the gate just confirmed quiet), so its
    end is a real pause boundary and the _next_ quiet tick commits it
    normally. Issued at most once per committed offset so a long silence
    doesn't keep re-triggering inference, and skipped once the uncommitted
    span already exceeds the window — that recording falls back to the final
    pass's single full-audio pass instead, same as it does when a pause never
    arrives at all.
  - **Concurrency and backoff.** At most one partial inference is ever in
    flight; a tick that fires mid-pass is dropped outright rather than
    queued. A pass slower than the current interval doubles it, capped at
    `maxIntervalMs` (default 4s); two consecutive passes slower than that cap,
    _or that fail outright_, give up partials for the rest of that recording
    (the final pass still runs as normal). Giving up reports an empty partial
    so the pill's waveform returns instead of freezing on stale text. A pass
    whose result arrives after the scheduler was stopped, or after a newer
    recording's scheduler has become the active one, never reaches `onPartial`
    — checked both inside the scheduler and again by the platform, which only
    ever forwards the currently-active recording's scheduler output.
  - **Engine-agnostic seam.** The scheduler depends only on
    `PartialTranscriptionEngine` (`transcribe(pcm): Promise<string>`, plus an
    optional latency hint) and a small clock interface, not on the
    transformers.js worker client directly. `partialTranscriptionEngineFor`
    (`apps/web/src/speech/local/localVoiceTranscriber.ts`) picks the engine
    per model: the local-dictation worker for Moonshine and Whisper, the
    desktop `exowattPhonon` bridge for Phonon-2 (below), so preview passes and
    the final pass always run on the same engine.
  - **Setting.** `exowatt.voiceLivePreview` (Settings › General › Dictation,
    "Show text while speaking", default on, visible only when Local is
    selected) gates the whole scheduler; off, local dictation behaves exactly
    like the non-streaming path above. Cloud dictation is unaffected.
  - **Controller.** `VoiceInputState` carries an optional `partialText`,
    settable only while `phase` is `"recording"` via
    `VoiceInputController.setPartialText()`. Left `undefined` everywhere
    else, so every existing state comparison (`toEqual`) and mobile (which
    never calls it) are unaffected. Alongside it, `VoiceInputState.preview`
    carries the captured draft with `partialText` already merged in
    (`resolveSpeechPreview`), for a composer to render in place of its own
    frozen content; it is computed, not stored input, so it is undefined
    whenever `partialText` is.
  - **Composer rendering.** `ComposerPromptEditorTiptap`'s `speechPreview`
    prop swaps the frozen, disabled editor for a read-only text mirror
    (`ComposerSpeechPreviewOverlay`) sharing its exact box model (padding,
    font, `max-h-52`/`overflow-y-auto` growth) so the composer's
    grow-then-scroll behavior is unchanged; the editor itself becomes an
    absolutely positioned, invisible sibling rather than unmounting, so it
    keeps its ProseMirror state intact for when the preview clears. The
    merged text is plain text, not the rich doc — the editor is disabled for
    the whole recording, so this is a preview, not a second renderer for
    marks or chips. The recording pill (`ExowattComposerSpeechButton.tsx`)
    keeps only the waveform, timer, and controls; its status region still
    carries the full `partialText` as `aria-label`. The preview is exposed as
    the read-only draft to assistive tech, and the frozen editor is `aria-hidden`.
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

### Phonon-2 on Apple silicon (desktop only)

[Phonon-2](https://huggingface.co/FermionResearch/Phonon-2-CoreML) is a
Parakeet TDT 0.6B v3 derivative compiled for the Apple Neural Engine (Open ASR
English WER ~5.2% against Moonshine's ~10%, tens of milliseconds per
utterance). It is the default local model where it can run: the desktop app on
darwin-arm64 with macOS 15 or later. Browsers, Linux, Windows and Intel Macs
never see it.

- **Why native, not the worker.** The model is a Core ML multifunction package
  that only Core ML can run, so the renderer cannot load it. The desktop main
  process owns it instead: `apps/desktop/src/phonon/` downloads it and drives
  `native/phonon-helper`, a small Swift executable (upstream's PhononCoreML
  library, vendored, plus a stdio JSON server) bundled under
  `Contents/Resources/phonon-helper/`. The renderer reaches it through the
  `exowattPhonon` desktop bridge (`apps/web/src/speech/local/phononTranscription.ts`),
  which plugs into the same `LocalModelStatusStore` and `VoiceTranscriber`
  contract as the worker models. Its `transcribePcmWithPhonon(pcm, signal)`
  takes 16 kHz mono PCM directly and serves both the final pass and the live
  preview's `PartialTranscriptionEngine`; preview passes are tens of
  milliseconds, so the scheduler rarely backs off.
- **Resident helper.** One helper process keeps the model loaded and answers
  requests in order; PCM crosses as a temp file, never base64. It exits after
  ten idle minutes and reloads in under two seconds on the next request.
- **Download and cache.** The main process downloads the pinned revision's
  runtime files (Core ML package, `decoder.bin`, `manifest.json`, NOTICE and
  licence; not the tarball, Python or CI clips) into
  `<userData>/models/phonon-2/<revision>.partial/`, verifies each against the
  SHA-256 pinned in `phononModelFiles.ts` (from upstream's `SHA256SUMS`), and
  renames the folder to `<revision>/` only when all of them check out, then
  prunes every other entry under `<userData>/models/phonon-2/` (an older
  revision, a stale `.partial`) so only the published one remains. Cancelled
  or interrupted downloads resume with HTTP range requests.
- **Neural Engine preparation.** The first load of an encoder function at a
  given path takes about a minute while macOS compiles it for the Neural
  Engine (cached by the OS, keyed on path), so the download is followed by a
  background `preparing` step that starts the helper and waits for it. The
  helper enables only the 15 s encoder function: every function costs that
  minute again, and 15 s windows cover any dictation length (longer audio is
  cut at pauses). The helper compiles the package to `Phonon-2.mlmodelc`
  beside it rather than the `phonon-coreml` cache Core ML's own library would
  otherwise use, and the service deletes the source `.mlpackage` once
  prepared (a second copy of the weights, ~330 MB total between the two).
  Core ML still keeps its own Neural Engine compiler (E5RT) cache outside the
  model folder, at `~/Library/Caches/p3-phonon-helper` (keyed by the helper
  executable's name); deleting the model also clears that cache, so nothing
  Phonon-2 wrote survives a delete.
- **Licences.** The vendored Swift code is Apache-2.0; `PhononTDT.xcframework`
  is upstream's prebuilt static decoder library. The weights are CC-BY-4.0 and
  carry attribution in the open-source licence notices even though they are
  downloaded, not bundled.
