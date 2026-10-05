import { afterEach, describe, expect, it } from "vite-plus/test";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient, HttpRouter } from "effect/unstable/http";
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

const makeHandler = (canOperate: boolean) => {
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
      Layer.provideMerge(FetchHttpClient.layer),
    ),
    { disableLogger: true },
  );
  disposers.push(dispose);
  return handler;
};

const wav = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]);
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
});
