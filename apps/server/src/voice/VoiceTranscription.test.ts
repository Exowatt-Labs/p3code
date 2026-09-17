// @effect-diagnostics preferSchemaOverJson:off outdatedApi:off - these tests use minimal JSON fixtures and Result assertions.
import { describe, expect, it } from "@effect/vitest";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { FetchHttpClient } from "effect/unstable/http";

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
});
