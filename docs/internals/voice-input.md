# Voice input

Transcription edits a composer draft. It does not submit an agent turn. Audio is
temporary client input, and only normal message submission sends the resulting
text to the agent. Mobile defaults to on-device transcription. Sending audio off
the device requires an explicit grant naming one environment and, for cloud
transcription, one provider.

The [shared controller](../../packages/client-runtime/src/voice-input/controller.ts)
owns the operation while the client supplies capture and transcription. Preparation
binds the transcriber and resolved locale for the whole recording. Draft ownership,
text, and revision are captured before recording and checked before insertion, so
a late transcript cannot overwrite a draft that was edited or replaced. A
transcriber may expose a streaming session, in which case audio leaves during
capture and `finish` replaces the file-based `transcribe`.

## Where audio may go

On mobile, on-device transcription needs no audio grant. Environment and cloud
transcription share a recorder and upload only finished recordings. The client
keeps the grant in device-bound secure storage, outside preference backups, and
rechecks it after native decoding and before upload.

The [web grant](../../apps/web/src/speech/voiceConsent.ts) lives outside the preferences snapshot so another
window saving unrelated settings cannot resurrect a revoked grant. Each new choice
gets a distinct grant, even if the destination was previously selected. The
[web hook](../../apps/web/src/speech/useEnvironmentSpeechInput.ts) binds the
controller to that grant and the selected environment's connection. It requires
`voiceTranscription` to use the environment's model or `cloudVoiceTranscription`
to forward audio to the selected provider. Changing the grant or losing the
connection, permission, or required capability discards both the active recording
and any recording retained for retry. It never chooses a fallback destination.
P3 adds one default: the desktop app's first run, with no saved choice, picks its
own environment, whose server runs on the same machine, so audio still never leaves
the device ([exowattLocalVoice.ts](../../apps/web/src/speech/exowattLocalVoice.ts)).
The settings page's transcription test uses the same hook. The microphone loopback
test captures separately for local playback and sends nothing. The transport
refuses redirects so credentials and audio cannot follow one to another host.

Transcript cleanup requires its own grant, off by default.
It sends text, never audio, to the text generation model of the draft's
own environment, because that is where its credentials live.

A cloud destination binds both the forwarding environment and the named provider.
It uses a separate, batch-only endpoint: changing a server key cannot upgrade
an environment-local grant, and a cloud recording never uses the streaming
socket or falls back to another provider or the environment's native model.

OpenRouter routes to many upstreams, so its grant also names the exact model and
the model travels with every upload as a query parameter. The server accepts only
ids present in OpenRouter's public ZDR-eligible transcription catalog,
which it caches for ten minutes after a successful read;
router aliases such as `openrouter/auto` or `:nitro` fail schema validation before
that. Requests set `provider.zdr` and carry no `models` fallback list. OpenRouter
applies the account's safety-retention policy when choosing an endpoint. The catalog
holds no credential or consent state, which is why it may be cached while key
presence is read fresh on every request.

## Server side

The [speech service](../../apps/server/src/speech/SpeechService.ts) runs
transcribe-cpp in a child process so a hung native call can be killed without
taking the server down; see [native.ts](../../apps/server/src/speech/native.ts)
for the packaging constraints (Node SEA, Electron ASAR). One native request runs
at a time. Batch uploads carry their options in the body framing defined in
[shared/speech.ts](../../packages/shared/src/speech.ts); streaming sends them in
the socket's first command. Model files and the selected model, hardware
placement, and unload timeout are environment state in server settings.
A model file from another app is installed as a symlink only after its SHA-256
matches a catalog entry, so the store never loads a file the catalog does not pin
and removing a model never deletes a file T3 Code did not download.

The Silero silence detector is optional. If its download fails, recordings use
raw audio during the retry cooldown so a detector outage cannot block dictation.
Explicitly installing a speech model also retries the detector without waiting.

### Phonon-2 engine (Exowatt)

On darwin-arm64 hosts (macOS 15+) whose server can resolve `p3-phonon-helper`,
the catalog adds Phonon-2, a Core ML Parakeet derivative that runs on the Apple
Neural Engine ([catalog.ts](../../apps/server/src/speech/exowatt/phonon/catalog.ts)).
The desktop app passes the bundled helper in `P3_PHONON_HELPER_PATH`. Any client of
such a server sees the row; a server on Linux, an Intel Mac or older macOS, or one
without the helper, never lists it. Its loaded model has the same shape as the
transcribe-cpp worker, so selection, unload timeout, interruption and streaming
stay SpeechService's. It has no native streaming: a stream buffers audio, previews
the first 30 seconds, and decodes the whole recording on finish. Hardware
placement and silence filtering do not apply.

The model is a pinned multi-file download, not one GGUF, so
[PhononModelStore](../../apps/server/src/speech/exowatt/phonon/PhononModelStore.ts)
wraps upstream's store for that id. Installing also compiles the package for the
Neural Engine (about a minute, reported as `verifying`), then deletes the source
package. Removal also clears `~/Library/Caches/p3-phonon-helper`, Core ML's own
compile cache, or a stale artifact survives a re-download.

The settings default is still upstream's Parakeet id and cannot tell "never chosen"
from "chose Parakeet". Where Phonon-2 runs, an uninstalled Parakeet default reads as
Phonon-2 and is saved once Phonon-2 is installed; an installed Parakeet is kept.

## Cancellation and resource ownership

Cancellation invalidates a result immediately, but resources stay owned until the
underlying work settles. Apple's native transcription call cannot be interrupted
once started. Releasing the session or deleting its recording when the abort signal
fires would race that work. The [transcription contract](../../packages/client-runtime/src/voice-input/transcription.ts)
therefore requires implementations to settle only after their work has stopped;
the [Apple binding](../../apps/mobile/src/native/voiceTranscription.ios.ts) checks
cancellation between native calls and discards late results. On the server,
interrupting a batch request kills the worker process instead; the next request
reloads the model.
