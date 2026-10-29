import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { HttpBody, HttpClientRequest } from "effect/http";

import { RemoteEnvironmentAuthorization } from "../authorization/service.ts";
import type { PreparedConnection } from "../connection/model.ts";
import { ManagedRelayDpopSigner } from "../relay/managedRelay.ts";
import { RemoteEnvironmentAuthFetchError } from "../rpc/http.ts";
import { executeAuthenticatedEnvironmentRawRequest } from "./environmentHttpAuth.ts";

export const VOICE_TRANSCRIPTION_PATH = "/api/voice/transcribe";
export const VOICE_TRANSCRIPTION_TIMEOUT_MS = 30 * 60_000;

/** Carries the server's own response text, which is already the user-facing explanation. */
export class VoiceTranscriptionHttpError extends Data.TaggedError("VoiceTranscriptionHttpError")<{
  readonly status: number;
  readonly message: string;
}> {}

const isSecureEnvironmentUrl = (baseUrl: string): boolean => {
  const url = new URL(baseUrl);
  return url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url.hostname));
};

const isLoopback = (hostname: string): boolean =>
  hostname === "localhost" || hostname === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(hostname);

/** POST a WAV body through the same cookie/bearer/DPoP path used by environment JSON requests. */
export const transcribeEnvironmentWav = Effect.fn("clientRuntime.state.transcribeEnvironmentWav")(
  function* (input: {
    readonly prepared: PreparedConnection;
    readonly wav: Uint8Array;
    readonly signal: AbortSignal;
    readonly timeoutMs?: number;
  }) {
    const signer = yield* Effect.serviceOption(ManagedRelayDpopSigner);
    const remoteAuthorization = yield* Effect.serviceOption(RemoteEnvironmentAuthorization);
    const response = yield* executeAuthenticatedEnvironmentRawRequest({
      prepared: input.prepared,
      signer,
      remoteAuthorization,
      method: "POST",
      url: (baseUrl) => `${baseUrl.replace(/\/$/, "")}${VOICE_TRANSCRIPTION_PATH}`,
      timeoutMs: input.timeoutMs ?? VOICE_TRANSCRIPTION_TIMEOUT_MS,
      requestInit: { signal: input.signal, redirect: "error" },
      validateUrl: validateVoiceEnvironmentUrl,
      request: ({ client, requestUrl, headers }) =>
        client.execute(
          HttpClientRequest.post(requestUrl, {
            headers: {
              ...headers,
              "content-type": "audio/wav",
              accept: "text/plain",
            },
            body: HttpBody.uint8Array(input.wav, "audio/wav"),
          }),
        ),
      isUnauthorizedResponse: (candidate) => candidate.status === 401,
    });
    if (response.status >= 200 && response.status < 300) {
      return yield* response.text;
    }
    const bodyText = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
    const message = bodyText.trim();
    return yield* new VoiceTranscriptionHttpError({
      status: response.status,
      message:
        message.length > 0 ? message : `Voice transcription failed (HTTP ${response.status}).`,
    });
  },
);

// Kept separate from the request for callers that want to reject an unsafe remote target first.
export const validateVoiceEnvironmentUrl = (baseUrl: string) =>
  Effect.try({
    try: () => {
      if (!isSecureEnvironmentUrl(baseUrl)) {
        throw new Error("Voice input requires HTTPS for remote environments.");
      }
    },
    catch: (cause) =>
      new RemoteEnvironmentAuthFetchError({
        message: "Voice input requires HTTPS for remote environments.",
        cause,
      }),
  });
