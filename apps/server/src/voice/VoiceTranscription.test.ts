// @effect-diagnostics preferSchemaOverJson:off outdatedApi:off - these tests use minimal JSON fixtures and Result assertions.
import { describe, expect, it } from "@effect/vitest";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as TestClock from "effect/testing/TestClock";
import { FetchHttpClient, HttpClient } from "effect/http";

import {
  EXACT_TRANSCRIPTION_PROMPT,
  MAX_VOICE_WAV_BYTES,
  transcribeWav,
  validateWav,
  VoiceCredentialError,
  VoiceGatewayError,
} from "./VoiceTranscription.ts";

const wav = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]);

const platformLayer = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);
const platformHttpLayer = Layer.merge(
  platformLayer,
  FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, globalThis.fetch))),
);

it.effect.each([
  { reason: "empty", bytes: new Uint8Array(), contentType: "audio/wav" },
  { reason: "content_type", bytes: wav, contentType: "application/octet-stream" },
  { reason: "wav_header", bytes: Uint8Array.from([1, 2, 3]), contentType: "audio/wav" },
  {
    reason: "oversized",
    bytes: new Uint8Array(MAX_VOICE_WAV_BYTES + 1),
    contentType: "audio/wav",
  },
] as const)("rejects invalid WAV input ($reason)", ({ reason, bytes, contentType }) =>
  Effect.gen(function* () {
    const result = yield* validateWav(bytes, contentType).pipe(Effect.result);
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { reason },
    });
  }),
);

describe("gateway transcription", () => {
  it.effect("reads the credential server-side and sends only the expected request", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* fs.makeTempDirectoryScoped({ prefix: "t3-voice-" });
      const authPath = `${path}/auth.json`;
      const secret = "gateway-secret-that-must-not-escape";
      yield* fs.writeFileString(authPath, JSON.stringify({ exowatt: { key: secret } }));
      const requests: Request[] = [];
      const fetch = async (request: Request | URL, init?: RequestInit) => {
        const captured =
          request instanceof Request
            ? new Request(request, init)
            : new Request(request.toString(), init);
        requests.push(captured);
        expect(captured.headers.get("authorization")).toBe(`Bearer ${secret}`);
        return Response.json({ choices: [{ message: { content: " hello world " } }] });
      };
      const fetchWithPreconnect = Object.assign(fetch, {
        preconnect: () => {},
      }) as typeof globalThis.fetch;
      const result = yield* transcribeWav(wav, authPath).pipe(
        Effect.provide(
          Layer.merge(
            platformLayer,
            FetchHttpClient.layer.pipe(
              Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchWithPreconnect)),
            ),
          ),
        ),
      );
      expect(result).toBe("hello world");
      expect(requests).toHaveLength(1);
      const body = (yield* Effect.promise(() => requests[0]!.json())) as {
        model: string;
        messages: Array<{ content: Array<{ text?: string; type: string }> }>;
      };
      expect(body.model).toBe("voxtral");
      expect(body.messages[0]!.content[0]).toEqual({
        type: "text",
        text: EXACT_TRANSCRIPTION_PROMPT,
      });
      expect(body.messages[0]!.content[1]!.type).toBe("input_audio");
      expect(JSON.stringify(body)).not.toContain(secret);
    }).pipe(Effect.provide(platformLayer)),
  );

  it.effect("does not expose malformed credentials or upstream response details", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* fs.makeTempDirectoryScoped({ prefix: "t3-voice-" });
      const authPath = `${path}/auth.json`;
      yield* fs.writeFileString(authPath, JSON.stringify({ exowatt: { key: 42 } }));
      const result = yield* transcribeWav(wav, authPath).pipe(
        Effect.result,
        Effect.provide(platformHttpLayer),
      );
      expect(result).toMatchObject({ _tag: "Failure", failure: new VoiceCredentialError() });
    }).pipe(Effect.provide(platformHttpLayer)),
  );

  it.effect("maps non-2xx and malformed gateway responses to safe errors", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* fs.makeTempDirectoryScoped({ prefix: "t3-voice-" });
      const authPath = `${path}/auth.json`;
      yield* fs.writeFileString(authPath, JSON.stringify({ exowatt: { key: "secret" } }));
      for (const response of [
        new Response("upstream details secret", { status: 500 }),
        Response.json({ choices: [] }),
      ]) {
        const fetch = Object.assign(async () => response, {
          preconnect: () => {},
        }) as typeof globalThis.fetch;
        const result = yield* transcribeWav(wav, authPath).pipe(
          Effect.result,
          Effect.provide(
            Layer.merge(
              platformLayer,
              FetchHttpClient.layer.pipe(
                Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)),
              ),
            ),
          ),
        );
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: new VoiceGatewayError({
            reason: response.status === 500 ? "request_failed" : "invalid_response",
          }),
        });
      }
    }).pipe(Effect.provide(platformLayer)),
  );

  it.effect("classifies an upstream audio-modality rejection as its own gateway error reason", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* fs.makeTempDirectoryScoped({ prefix: "t3-voice-" });
      const authPath = `${path}/auth.json`;
      yield* fs.writeFileString(authPath, JSON.stringify({ exowatt: { key: "secret" } }));
      const fetch = Object.assign(
        async () =>
          new Response("BadRequestError: Model does not support audio modality", {
            status: 500,
          }),
        { preconnect: () => {} },
      ) as typeof globalThis.fetch;
      const result = yield* transcribeWav(wav, authPath).pipe(
        Effect.result,
        Effect.provide(
          Layer.merge(
            platformLayer,
            FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch))),
          ),
        ),
      );
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: new VoiceGatewayError({ reason: "audio_unsupported" }),
      });
    }).pipe(Effect.provide(platformLayer)),
  );

  it.effect(
    "logs the upstream status and a bounded, sanitized body snippet for other gateway failures",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* fs.makeTempDirectoryScoped({ prefix: "t3-voice-" });
        const authPath = `${path}/auth.json`;
        const secret = "gateway-secret-that-must-not-be-logged";
        const base64Blob = "A".repeat(80);
        const longBody = `upstream  failure\nkey=${secret}\nblob=${base64Blob}\n${"lorem ipsum ".repeat(40)}`;
        yield* fs.writeFileString(authPath, JSON.stringify({ exowatt: { key: secret } }));
        const fetch = Object.assign(async () => new Response(longBody, { status: 503 }), {
          preconnect: () => {},
        }) as typeof globalThis.fetch;
        const messages: unknown[] = [];
        const logger = Logger.make<unknown, void>(({ message }) => {
          messages.push(message);
        });
        const result = yield* transcribeWav(wav, authPath).pipe(
          Effect.result,
          Effect.provide(
            Layer.mergeAll(
              platformLayer,
              FetchHttpClient.layer.pipe(
                Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch)),
              ),
              Logger.layer([logger], { mergeWithExisting: false }),
            ),
          ),
        );
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: new VoiceGatewayError({ reason: "request_failed" }),
        });
        expect(messages).toHaveLength(1);
        const [logMessage, annotations] = messages[0] as [string, { status: number; body: string }];
        expect(logMessage).toBe("voice.transcribeWav: gateway request failed");
        expect(annotations.status).toBe(503);
        expect(annotations.body.length).toBeLessThanOrEqual(300);
        expect(annotations.body).toContain("upstream failure");
        expect(annotations.body).not.toContain(secret);
        expect(annotations.body).not.toContain(base64Blob);
        expect(annotations.body).toContain("[redacted]");
        expect(annotations.body).toContain("[blob]");
      }).pipe(Effect.provide(platformLayer)),
  );

  it.effect("fails with a timeout reason if the gateway never responds", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* fs.makeTempDirectoryScoped({ prefix: "t3-voice-" });
      const authPath = `${path}/auth.json`;
      yield* fs.writeFileString(authPath, JSON.stringify({ exowatt: { key: "secret" } }));
      const requestStarted = yield* Deferred.make<void>();
      const hangingHttpClient = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make(() =>
          Effect.gen(function* () {
            yield* Deferred.succeed(requestStarted, undefined);
            return yield* Effect.never;
          }),
        ),
      );
      const fiber = yield* transcribeWav(wav, authPath).pipe(
        Effect.result,
        Effect.provide(Layer.merge(platformLayer, hangingHttpClient)),
        Effect.forkChild(),
      );
      yield* Deferred.await(requestStarted);
      yield* TestClock.adjust("2 minutes");
      const result = yield* Fiber.join(fiber);
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: new VoiceGatewayError({ reason: "timeout" }),
      });
    }).pipe(Effect.provide(platformLayer)),
  );
});
