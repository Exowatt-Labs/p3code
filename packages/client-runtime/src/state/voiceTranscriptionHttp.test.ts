import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { RemoteEnvironmentAuthorization } from "../authorization/service.ts";
import {
  PrimaryConnectionTarget,
  RelayConnectionTarget,
  type PreparedConnection,
} from "../connection/model.ts";
import { ManagedRelayDpopSigner } from "../relay/managedRelay.ts";
import { layerRemoteHttpClient } from "../rpc/http.ts";
import { transcribeEnvironmentWav, VoiceTranscriptionHttpError } from "./voiceTranscriptionHttp.ts";

const environmentId = EnvironmentId.make("voice-environment");
const wav = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x57, 0x41, 0x56, 0x45]);

const primary = (
  httpAuthorization: PreparedConnection["httpAuthorization"],
): PreparedConnection => ({
  environmentId,
  label: "Local",
  httpBaseUrl: "http://127.0.0.1:43123",
  socketUrl: "ws://127.0.0.1:43123/ws",
  httpAuthorization,
  target: new PrimaryConnectionTarget({
    environmentId,
    label: "Local",
    httpBaseUrl: "http://127.0.0.1:43123",
    wsBaseUrl: "ws://127.0.0.1:43123/ws",
  }),
});

describe("environment voice HTTP", () => {
  it.effect("fails with the server's response text when the request is not 2xx", () => {
    const signal = new AbortController().signal;
    const fetch = async () =>
      new Response(
        "Cloud dictation is unavailable: the LLM gateway is currently rejecting audio (provider-side). Try again later or turn on local transcription in Settings \u203a General \u203a Dictation.",
        { status: 503 },
      );
    return transcribeEnvironmentWav({ prepared: primary(null), wav, signal }).pipe(
      Effect.provide(layerRemoteHttpClient(fetch)),
      Effect.result,
      Effect.map((result) => {
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: new VoiceTranscriptionHttpError({
            status: 503,
            message:
              "Cloud dictation is unavailable: the LLM gateway is currently rejecting audio (provider-side). Try again later or turn on local transcription in Settings \u203a General \u203a Dictation.",
          }),
        });
      }),
    );
  });

  it.effect("falls back to a generic message for a non text/plain error body", () => {
    const signal = new AbortController().signal;
    const fetch = async () =>
      new Response("<html><body><h1>502 Bad Gateway</h1></body></html>", {
        status: 502,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    return transcribeEnvironmentWav({ prepared: primary(null), wav, signal }).pipe(
      Effect.provide(layerRemoteHttpClient(fetch)),
      Effect.result,
      Effect.map((result) => {
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: new VoiceTranscriptionHttpError({
            status: 502,
            message: "Voice transcription failed (HTTP 502).",
          }),
        });
      }),
    );
  });

  it.effect("does not hang when an error response's body stalls", () => {
    const signal = new AbortController().signal;
    return Effect.gen(function* () {
      const fetch = async () =>
        new Response(new ReadableStream({ start() {} }), {
          status: 502,
          headers: { "content-type": "text/plain" },
        });
      const fiber = yield* transcribeEnvironmentWav({ prepared: primary(null), wav, signal }).pipe(
        Effect.provide(layerRemoteHttpClient(fetch)),
        Effect.result,
        Effect.forkChild,
      );
      yield* TestClock.adjust("31 seconds");
      const result = yield* Fiber.join(fiber);
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: new VoiceTranscriptionHttpError({
          status: 502,
          message: "Voice transcription failed (HTTP 502).",
        }),
      });
    });
  });

  it.effect("uses cookies for local environments and forwards the abort signal", () => {
    const signal = new AbortController().signal;
    const calls: Array<{ readonly init: RequestInit; readonly body: Uint8Array }> = [];
    const fetch = async (_request: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        init: init ?? {},
        body: new Uint8Array(await new Response(init?.body).arrayBuffer()),
      });
      return new Response("transcript");
    };
    return transcribeEnvironmentWav({ prepared: primary(null), wav, signal }).pipe(
      Effect.provide(layerRemoteHttpClient(fetch)),
      Effect.map((result) => {
        expect(result).toBe("transcript");
        expect(calls[0]!.init.credentials).toBe("include");
        expect((calls[0]!.init.signal as AbortSignal).aborted).toBe(false);
        expect(calls[0]!.body).toEqual(wav);
      }),
    );
  });

  it.effect("uses bearer authorization without sending cookies", () => {
    const calls: RequestInit[] = [];
    const fetch = async (_request: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init ?? {});
      return new Response("bearer transcript");
    };
    return transcribeEnvironmentWav({
      prepared: primary({ _tag: "Bearer", token: "bearer-token" }),
      wav,
      signal: new AbortController().signal,
    }).pipe(
      Effect.provide(layerRemoteHttpClient(fetch)),
      Effect.map((result) => {
        expect(result).toBe("bearer transcript");
        expect(new Headers(calls[0]!.headers).get("authorization")).toBe("Bearer bearer-token");
        expect(calls[0]!.credentials).toBeUndefined();
      }),
    );
  });

  it.effect("renews a rejected DPoP credential before surfacing an error", () => {
    const remoteTarget = new RelayConnectionTarget({ environmentId, label: "Remote" });
    const prepared: PreparedConnection = {
      environmentId,
      label: "Remote",
      httpBaseUrl: "https://remote.example.test",
      socketUrl: "wss://remote.example.test/ws",
      httpAuthorization: { _tag: "Dpop", accessToken: "stale-token", expiresAtEpochMs: 0 },
      target: remoteTarget,
    };
    const authorizations: Array<string | undefined> = [];
    const requestTokens: string[] = [];
    const fetch = async (_request: RequestInfo | URL, init?: RequestInit) => {
      const token = new Headers(init?.headers).get("authorization") ?? "";
      requestTokens.push(token);
      return requestTokens.length === 1
        ? new Response("expired", { status: 401 })
        : new Response("renewed transcript");
    };
    const signer = ManagedRelayDpopSigner.of({
      thumbprint: Effect.succeed("thumbprint"),
      createProof: () => Effect.succeed("proof"),
    });
    const authorization = RemoteEnvironmentAuthorization.of({
      authorizeBearer: () => Effect.die("not used"),
      authorizeDpop: () => Effect.die("not used"),
      authorizeDpopHttp: ({ rejectedAccessToken }) => {
        authorizations.push(rejectedAccessToken);
        return Effect.succeed({
          environmentId,
          label: "Remote",
          httpBaseUrl: "https://remote.example.test",
          httpAuthorization: {
            _tag: "Dpop" as const,
            accessToken: rejectedAccessToken === undefined ? "first-token" : "renewed-token",
            expiresAtEpochMs: 3_600_000,
          },
        });
      },
    });
    return transcribeEnvironmentWav({ prepared, wav, signal: new AbortController().signal }).pipe(
      Effect.provide(layerRemoteHttpClient(fetch)),
      Effect.provideService(ManagedRelayDpopSigner, signer),
      Effect.provideService(RemoteEnvironmentAuthorization, authorization),
      Effect.map((result) => {
        expect(result).toBe("renewed transcript");
        expect(authorizations).toEqual([undefined, "first-token"]);
        expect(requestTokens).toEqual(["DPoP first-token", "DPoP renewed-token"]);
      }),
    );
  });

  it.effect("signs DPoP requests for a remote environment", () => {
    const remoteTarget = new RelayConnectionTarget({ environmentId, label: "Remote" });
    const prepared: PreparedConnection = {
      environmentId,
      label: "Remote",
      httpBaseUrl: "https://remote.example.test",
      socketUrl: "wss://remote.example.test/ws",
      httpAuthorization: { _tag: "Dpop", accessToken: "access-token", expiresAtEpochMs: 0 },
      target: remoteTarget,
    };
    const calls: RequestInit[] = [];
    const fetch = async (_request: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init ?? {});
      return new Response("remote transcript");
    };
    const signer = ManagedRelayDpopSigner.of({
      thumbprint: Effect.succeed("thumbprint"),
      createProof: (input) => Effect.succeed(`proof-${input.method}`),
    });
    const authorization = RemoteEnvironmentAuthorization.of({
      authorizeBearer: () => Effect.die("not used"),
      authorizeDpop: () => Effect.die("not used"),
      authorizeDpopHttp: () =>
        Effect.succeed({
          environmentId,
          label: "Remote",
          httpBaseUrl: "https://remote.example.test",
          httpAuthorization: {
            _tag: "Dpop" as const,
            accessToken: "remote-access-token",
            expiresAtEpochMs: 3_600_000,
          },
        }),
    });
    return transcribeEnvironmentWav({ prepared, wav, signal: new AbortController().signal }).pipe(
      Effect.provide(layerRemoteHttpClient(fetch)),
      Effect.provideService(ManagedRelayDpopSigner, signer),
      Effect.provideService(RemoteEnvironmentAuthorization, authorization),
      Effect.map((result) => {
        expect(result).toBe("remote transcript");
        expect(new Headers(calls[0]!.headers).get("authorization")).toBe(
          "DPoP remote-access-token",
        );
        expect(new Headers(calls[0]!.headers).get("dpop")).toBe("proof-POST");
      }),
    );
  });
});
