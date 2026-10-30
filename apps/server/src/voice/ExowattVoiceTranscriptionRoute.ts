import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import {
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
} from "effect/http";

import { authenticateRawRouteWithScope } from "../http.ts";
import {
  MAX_VOICE_WAV_BYTES,
  transcribeWav,
  validateWav,
  VoiceInvalidAudioError,
} from "./VoiceTranscription.ts";

export const VOICE_TRANSCRIPTION_PATH = "/api/voice/transcribe";

/** Binary WAV route; authenticate before reading audio and keep gateway errors opaque. */
export const voiceTranscriptionRouteLayer = HttpRouter.add(
  "POST",
  VOICE_TRANSCRIPTION_PATH,
  Effect.gen(function* () {
    yield* authenticateRawRouteWithScope(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const contentLength = request.headers["content-length"];
    if (contentLength !== undefined) {
      const parsedLength = Number(contentLength);
      if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) {
        return HttpServerResponse.text("Invalid Content-Length.", { status: 400 });
      }
      if (parsedLength > MAX_VOICE_WAV_BYTES) {
        return HttpServerResponse.text("Audio body is too large.", { status: 413 });
      }
    }
    const contentType = request.headers["content-type"];
    const wav = yield* request.arrayBuffer.pipe(
      Effect.map((body) => new Uint8Array(body)),
      Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.bytes(MAX_VOICE_WAV_BYTES)),
      Effect.mapError(() => new VoiceInvalidAudioError({ reason: "oversized" })),
    );
    yield* validateWav(wav, contentType);
    return yield* transcribeWav(wav).pipe(
      Effect.map((transcript) =>
        HttpServerResponse.text(transcript, {
          contentType: "text/plain; charset=utf-8",
          headers: { "cache-control": "no-store" },
        }),
      ),
    );
  }).pipe(
    Effect.catchTags({
      EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
      EnvironmentInternalError: HttpServerRespondable.toResponse,
      EnvironmentOperationForbiddenError: HttpServerRespondable.toResponse,
      EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
      VoiceInvalidAudioError: (error) =>
        Effect.succeed(
          HttpServerResponse.text(`Invalid audio (${error.reason}).`, {
            status: error.reason === "oversized" ? 413 : 400,
          }),
        ),
      VoiceCredentialError: () =>
        Effect.succeed(
          HttpServerResponse.text("Voice transcription is not configured.", { status: 503 }),
        ),
      VoiceGatewayError: (error) =>
        Effect.succeed(
          error.reason === "audio_unsupported"
            ? HttpServerResponse.text(
                "Cloud dictation is unavailable: the LLM gateway is currently rejecting audio (provider-side). Try again later or turn on local transcription in Settings \u203a General \u203a Dictation.",
                { status: 503 },
              )
            : error.reason === "timeout"
              ? HttpServerResponse.text("Voice transcription timed out.", { status: 504 })
              : HttpServerResponse.text("Voice transcription gateway request failed.", {
                  status: 502,
                }),
        ),
    }),
  ),
);
