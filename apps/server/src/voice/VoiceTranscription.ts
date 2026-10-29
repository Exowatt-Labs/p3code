// @effect-diagnostics preferSchemaOverJson:off - auth.json is an untrusted, deliberately minimal shape.
import * as NodeOS from "node:os";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { HttpBody, HttpClient } from "effect/http";

export const VOICE_TRANSCRIPTION_GATEWAY_URL = "https://llm.dev.exowatt.com/v1/chat/completions";
export const VOICE_TRANSCRIPTION_MODEL = "voxtral";
export const MAX_VOICE_WAV_BYTES = 16 * 1024 * 1024;
export const VOICE_TRANSCRIPTION_GATEWAY_TIMEOUT = "2 minutes";

// This prompt deliberately asks for no interpretation. The gateway response is still
// schema-checked below, so an upstream answer cannot become an arbitrary API response.
export const EXACT_TRANSCRIPTION_PROMPT =
  "Transcribe this audio exactly as spoken. Return only the transcription text, with no commentary, corrections, or formatting.";

export class VoiceInvalidAudioError extends Data.TaggedError("VoiceInvalidAudioError")<{
  readonly reason: "empty" | "oversized" | "content_type" | "wav_header";
}> {}

export class VoiceCredentialError extends Data.TaggedError("VoiceCredentialError")<{}> {}

export class VoiceGatewayError extends Data.TaggedError("VoiceGatewayError")<{
  readonly reason: "request_failed" | "invalid_response" | "audio_unsupported" | "timeout";
}> {}

const AUDIO_UNSUPPORTED_MARKER = "does not support audio modality";

const BEARER_OR_API_KEY_PATTERN = /\b(sk-|Bearer\s+)[\w.-]+/gi;
const LONG_BASE64_RUN_PATTERN = /[A-Za-z0-9+/=]{64,}/g;

/**
 * Collapses whitespace, redacts the gateway key and anything key-shaped, and bounds the
 * length; the upstream body otherwise never leaves the process.
 */
const sanitizeGatewaySnippet = (text: string, key: string): string =>
  text
    .replaceAll(key, "[redacted]")
    .replaceAll(BEARER_OR_API_KEY_PATTERN, "$1[redacted]")
    .replaceAll(LONG_BASE64_RUN_PATTERN, "[blob]")
    .replaceAll(/\s+/g, " ")
    .trim()
    .slice(0, 300);

export const isWavContentType = (contentType: string | undefined): boolean => {
  if (contentType === undefined) return false;
  const mediaType = contentType.split(";", 1)[0]?.trim().toLowerCase();
  return mediaType === "audio/wav" || mediaType === "audio/x-wav";
};

export const isWav = (bytes: Uint8Array): boolean =>
  bytes.byteLength >= 12 &&
  bytes[0] === 0x52 &&
  bytes[1] === 0x49 &&
  bytes[2] === 0x46 &&
  bytes[3] === 0x46 &&
  bytes[8] === 0x57 &&
  bytes[9] === 0x41 &&
  bytes[10] === 0x56 &&
  bytes[11] === 0x45;

export const validateWav = (
  bytes: Uint8Array,
  contentType: string | undefined,
): Effect.Effect<void, VoiceInvalidAudioError> => {
  if (!isWavContentType(contentType)) {
    return Effect.fail(new VoiceInvalidAudioError({ reason: "content_type" }));
  }
  if (bytes.byteLength === 0) {
    return Effect.fail(new VoiceInvalidAudioError({ reason: "empty" }));
  }
  if (bytes.byteLength > MAX_VOICE_WAV_BYTES) {
    return Effect.fail(new VoiceInvalidAudioError({ reason: "oversized" }));
  }
  if (!isWav(bytes)) {
    return Effect.fail(new VoiceInvalidAudioError({ reason: "wav_header" }));
  }
  return Effect.void;
};

const authFilePath = (path: Path.Path): string => {
  const configuredDirectory = process.env.PI_CODING_AGENT_DIR?.trim();
  const root =
    configuredDirectory && configuredDirectory.length > 0
      ? configuredDirectory
      : path.join(NodeOS.homedir(), ".pi", "agent");
  return path.join(root, "auth.json");
};

/** Read only the gateway key; neither the file contents nor the key is included in failures. */
export const readExowattGatewayKey = Effect.fn("voice.readExowattGatewayKey")(function* (
  overrideAuthFilePath?: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const contents = yield* fileSystem
    .readFileString(overrideAuthFilePath ?? authFilePath(path))
    .pipe(Effect.mapError(() => new VoiceCredentialError()));
  return yield* Effect.try({
    try: () => {
      const parsed: unknown = JSON.parse(contents);
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        !("exowatt" in parsed) ||
        typeof parsed.exowatt !== "object" ||
        parsed.exowatt === null ||
        !("key" in parsed.exowatt) ||
        typeof parsed.exowatt.key !== "string" ||
        parsed.exowatt.key.length === 0
      ) {
        throw new Error("malformed credential");
      }
      return parsed.exowatt.key;
    },
    catch: () => new VoiceCredentialError(),
  });
});

const gatewayRequestBody = (wav: Uint8Array) => ({
  model: VOICE_TRANSCRIPTION_MODEL,
  messages: [
    {
      role: "user",
      content: [
        { type: "text", text: EXACT_TRANSCRIPTION_PROMPT },
        {
          type: "input_audio",
          input_audio: { data: Buffer.from(wav).toString("base64"), format: "wav" },
        },
      ],
    },
  ],
});

const decodeTranscript = (body: unknown): string | null => {
  if (typeof body !== "object" || body === null || !("choices" in body)) return null;
  const choices = body.choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const first = choices[0];
  if (typeof first !== "object" || first === null || !("message" in first)) return null;
  const message = first.message;
  if (typeof message !== "object" || message === null || !("content" in message)) return null;
  return typeof message.content === "string" ? message.content.trim() : null;
};

export const transcribeWav = Effect.fn("voice.transcribeWav")(function* (
  wav: Uint8Array,
  overrideAuthFilePath?: string,
) {
  const key = yield* readExowattGatewayKey(overrideAuthFilePath);
  const client = yield* HttpClient.HttpClient;
  return yield* Effect.gen(function* () {
    const response = yield* client
      .post(VOICE_TRANSCRIPTION_GATEWAY_URL, {
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: HttpBody.jsonUnsafe(gatewayRequestBody(wav)),
      })
      .pipe(
        Effect.tapError((error) =>
          Effect.logWarning("voice.transcribeWav: gateway request failed (transport)", {
            reason: error.reason._tag,
          }),
        ),
        Effect.mapError(() => new VoiceGatewayError({ reason: "request_failed" })),
      );

    if (!(response.status >= 200 && response.status < 300)) {
      const bodyText = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
      if (bodyText.toLowerCase().includes(AUDIO_UNSUPPORTED_MARKER)) {
        yield* Effect.logWarning("voice.transcribeWav: gateway rejected audio modality", {
          status: response.status,
        });
        return yield* new VoiceGatewayError({ reason: "audio_unsupported" });
      }
      yield* Effect.logWarning("voice.transcribeWav: gateway request failed", {
        status: response.status,
        body: sanitizeGatewaySnippet(bodyText, key),
      });
      return yield* new VoiceGatewayError({ reason: "request_failed" });
    }

    const body = yield* response.json.pipe(
      Effect.mapError(() => new VoiceGatewayError({ reason: "invalid_response" })),
    );
    const transcript = decodeTranscript(body);
    if (transcript === null) {
      return yield* new VoiceGatewayError({ reason: "invalid_response" });
    }
    return transcript;
  }).pipe(
    Effect.timeout(VOICE_TRANSCRIPTION_GATEWAY_TIMEOUT),
    Effect.catchTags({
      TimeoutError: () => new VoiceGatewayError({ reason: "timeout" }),
    }),
  );
});
