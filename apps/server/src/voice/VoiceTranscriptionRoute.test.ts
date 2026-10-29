// @effect-diagnostics nodeBuiltinImport:off -- plain (non-Effect) test file; a temp auth.json is simplest via node:fs/path.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient, HttpClient, HttpClientResponse, HttpRouter } from "effect/http";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  VOICE_TRANSCRIPTION_PATH,
  voiceTranscriptionRouteLayer,
} from "./ExowattVoiceTranscriptionRoute.ts";
import { MAX_VOICE_WAV_BYTES } from "./VoiceTranscription.ts";

const disposers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
});

const makeHandler = (
  canOperate: boolean,
  httpClientLayer: Layer.Layer<HttpClient.HttpClient> = FetchHttpClient.layer,
) => {
  const authLayer = Layer.succeed(EnvironmentAuth.EnvironmentAuth, {
    authenticateHttpRequest: () =>
      Effect.succeed({
        scopes: [canOperate ? AuthOrchestrationOperateScope : AuthOrchestrationReadScope],
      }),
  } as unknown as EnvironmentAuth.EnvironmentAuth["Service"]);
  const { handler, dispose } = HttpRouter.toWebHandler(
    voiceTranscriptionRouteLayer.pipe(
      Layer.provideMerge(authLayer),
      Layer.provideMerge(NodeServices.layer),
      Layer.provideMerge(httpClientLayer),
    ),
    { disableLogger: true },
  );
  disposers.push(dispose);
  return handler;
};

/** Points PI_CODING_AGENT_DIR at a temp dir with a usable auth.json so the route reaches the gateway call. */
const withGatewayCredential = async (): Promise<void> => {
  const authDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-voice-route-"));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = authDir;
  disposers.push(async () => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    await NodeFSP.rm(authDir, { recursive: true, force: true });
  });
  await NodeFSP.writeFile(
    NodePath.join(authDir, "auth.json"),
    JSON.stringify({ exowatt: { key: "test-gateway-key" } }),
  );
};

const wav = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]);
// Passes isWav's RIFF/WAVE header check, so these requests reach the gateway call.
const validWav = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]);
const request = (body: Uint8Array, headers: Record<string, string> = {}) =>
  new Request(`http://local.test${VOICE_TRANSCRIPTION_PATH}`, {
    method: "POST",
    body,
    headers: { "content-type": "audio/wav", ...headers },
  });

describe("Exowatt voice transcription route", () => {
  it("requires operate scope before processing an audio body", async () => {
    const response = await makeHandler(false)(request(wav));
    expect(response.status).toBe(403);
  });

  it("rejects invalid and oversized audio without contacting the gateway", async () => {
    const handler = makeHandler(true);
    expect((await handler(request(wav, { "content-type": "text/plain" }))).status).toBe(400);
    expect((await handler(request(Uint8Array.from([1, 2, 3])))).status).toBe(400);
    expect(
      (await handler(request(wav, { "content-length": String(MAX_VOICE_WAV_BYTES + 1) }))).status,
    ).toBe(413);
  });

  it("answers an upstream audio-modality rejection with an actionable 503, not a bare 502", async () => {
    await withGatewayCredential();
    const rejectingHttpClient = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((httpRequest) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            httpRequest,
            new Response("BadRequestError: Model does not support audio modality", {
              status: 500,
            }),
          ),
        ),
      ),
    );
    const handler = makeHandler(true, rejectingHttpClient);
    const response = await handler(request(validWav));
    expect(response.status).toBe(503);
    const body = await response.text();
    expect(body).toContain("Cloud dictation is unavailable");
    expect(body).toContain("rejecting audio (provider-side)");
  });

  it("keeps other gateway failures a 502 without upstream detail", async () => {
    await withGatewayCredential();
    const failingHttpClient = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((httpRequest) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            httpRequest,
            new Response("unrelated upstream failure detail", { status: 500 }),
          ),
        ),
      ),
    );
    const handler = makeHandler(true, failingHttpClient);
    const response = await handler(request(validWav));
    expect(response.status).toBe(502);
    const body = await response.text();
    expect(body).toBe("Voice transcription gateway request failed.");
  });
});
