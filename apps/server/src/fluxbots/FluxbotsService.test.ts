import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { FLUXBOTS_CONFIG_SECRET, FLUXBOTS_TOKEN_REJECTED } from "./FluxbotsConfig.ts";
import * as FluxbotsHttp from "./FluxbotsHttp.ts";
import * as FluxbotsService from "./FluxbotsService.ts";

function makeLayer(options: {
  readonly stored?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly respond?: (
    input: FluxbotsHttp.FluxbotsHttpRequest,
  ) => FluxbotsHttp.FluxbotsHttpResponse | FluxbotsHttp.FluxbotsHttpError;
}) {
  const values = new Map<string, Uint8Array>();
  if (options.stored !== undefined) {
    values.set(FLUXBOTS_CONFIG_SECRET, new TextEncoder().encode(options.stored));
  }
  const requests: FluxbotsHttp.FluxbotsHttpRequest[] = [];
  const secrets = Layer.mock(ServerSecretStore.ServerSecretStore)({
    get: (name) => Effect.sync(() => Option.fromNullishOr(values.get(name))),
    set: (name, value) => Effect.sync(() => void values.set(name, value)),
    remove: (name) => Effect.sync(() => void values.delete(name)),
  });
  const http = FluxbotsHttp.layerFromFixtures(
    options.respond ?? (() => ({ status: 200, json: { items: [] } })),
    (input) => requests.push(input),
  );
  const layer = FluxbotsService.layer({ env: options.env ?? {} }).pipe(
    Layer.provide(secrets),
    Layer.provide(http),
  );
  return { layer, values, requests };
}

describe("FluxbotsService", () => {
  it.effect("tells subscribers about every token save and clear, token included", () => {
    const { layer } = makeLayer({});
    return Effect.gen(function* () {
      const fluxbots = yield* FluxbotsService.FluxbotsService;
      const { latest, changes } = yield* fluxbots.subscribeCredential;
      expect(latest.token).toBeNull();
      yield* fluxbots.configure({ token: "fxb_one" });
      const saved = yield* changes.pipe(Stream.runHead, Effect.map(Option.getOrThrow));
      expect(saved).toMatchObject({ token: "fxb_one", tokenSource: "settings" });
    }).pipe(Effect.scoped, Effect.provide(layer));
  });

  it.effect("keeps the token in the secret store, never in the status, and clears it", () => {
    const { layer, values } = makeLayer({});
    return Effect.gen(function* () {
      const fluxbots = yield* FluxbotsService.FluxbotsService;
      expect((yield* fluxbots.status).configured).toBe(false);
      expect((yield* fluxbots.test()).ok).toBe(false);

      const status = yield* fluxbots.configure({ token: " fxb_secret " });
      expect(status).toMatchObject({ configured: true, tokenSource: "settings" });
      expect(JSON.stringify(status)).not.toContain("fxb_");
      expect((yield* fluxbots.resolveCredential).token).toBe("fxb_secret");
      expect(new TextDecoder().decode(values.get(FLUXBOTS_CONFIG_SECRET))).toContain("fxb_secret");

      expect((yield* fluxbots.configure({ token: null })).configured).toBe(false);
      expect(values.has(FLUXBOTS_CONFIG_SECRET)).toBe(false);
    }).pipe(Effect.provide(layer));
  });

  it.effect("refuses to manage a token the environment sets", () =>
    Effect.gen(function* () {
      const fluxbots = yield* FluxbotsService.FluxbotsService;
      const error = yield* Effect.flip(fluxbots.configure({ token: "fxb_other" }));
      expect(error.reason).toContain("P3_FLUXBOTS_TOKEN");
    }).pipe(Effect.provide(makeLayer({ env: { P3_FLUXBOTS_TOKEN: "fxb_env" } }).layer)),
  );

  it.effect("reports a rejected token as the status' last error until a request works", () => {
    let reject = true;
    const { layer } = makeLayer({
      stored: JSON.stringify({ token: "fxb_saved" }),
      respond: () => (reject ? { status: 401, json: null } : { status: 200, json: { items: [] } }),
    });
    return Effect.gen(function* () {
      const fluxbots = yield* FluxbotsService.FluxbotsService;
      const error = yield* Effect.flip(fluxbots.listBots());
      expect(error).toMatchObject({ reason: FLUXBOTS_TOKEN_REJECTED, httpStatus: 401 });
      expect((yield* fluxbots.status).lastError).toBe(FLUXBOTS_TOKEN_REJECTED);
      reject = false;
      expect(yield* fluxbots.test()).toEqual({ ok: true, botCount: 0, error: null });
      expect((yield* fluxbots.status).lastError).toBeNull();
    }).pipe(Effect.provide(layer));
  });

  it.effect("starts a chat by creating the thread with the bot, then posting the text", () => {
    const { layer, requests } = makeLayer({
      stored: JSON.stringify({ token: "fxb_saved" }),
      respond: (input) =>
        input.url.endsWith("/v1/threads")
          ? { status: 201, json: { id: "thr_1", title: null, participants: [] } }
          : { status: 201, json: { message: { id: "msg_1" }, run: { id: "run_1" } } },
    });
    return Effect.gen(function* () {
      const fluxbots = yield* FluxbotsService.FluxbotsService;
      expect(yield* fluxbots.startChat({ botId: "bot_1", text: " hello " })).toEqual({
        threadId: "thr_1",
        runId: "run_1",
      });
      expect(
        requests.map(({ method, url, body, token }) => ({ method, url, body, token })),
      ).toEqual([
        {
          method: "POST",
          url: "https://fluxbots.apps.exowatt.com/v1/threads",
          body: { participants: [{ kind: "bot", subject: "bot_1" }] },
          token: "fxb_saved",
        },
        {
          method: "POST",
          url: "https://fluxbots.apps.exowatt.com/v1/threads/thr_1/messages",
          body: { content: "hello" },
          token: "fxb_saved",
        },
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("names the created thread when the first message fails, so a retry reuses it", () => {
    const { layer } = makeLayer({
      stored: JSON.stringify({ token: "fxb_saved" }),
      respond: (input) =>
        input.url.endsWith("/v1/threads")
          ? { status: 201, json: { id: "thr_1", title: null, participants: [] } }
          : { status: 500, json: null },
    });
    return Effect.gen(function* () {
      const fluxbots = yield* FluxbotsService.FluxbotsService;
      const error = yield* Effect.flip(fluxbots.startChat({ botId: "bot_1", text: "hello" }));
      expect(error).toMatchObject({ operation: "startChat", threadId: "thr_1" });
    }).pipe(Effect.provide(layer));
  });

  it.effect("maps an unreachable service to a typed error, and settles a run poll on it", () =>
    Effect.gen(function* () {
      const fluxbots = yield* FluxbotsService.FluxbotsService;
      const error = yield* Effect.flip(fluxbots.listBots());
      expect(error.operation).toBe("listBots");
      expect(error.reason).toBe("Could not reach FluxBots (ECONNREFUSED).");
      expect(yield* fluxbots.runStatus("run_1")).toEqual({
        runId: "run_1",
        status: "unavailable",
        reason: "Could not reach FluxBots (ECONNREFUSED).",
      });
    }).pipe(
      Effect.provide(
        makeLayer({
          stored: JSON.stringify({ token: "fxb_saved" }),
          respond: (input) =>
            new FluxbotsHttp.FluxbotsHttpError({
              url: input.url,
              reason: "network",
              detail: "ECONNREFUSED",
            }),
        }).layer,
      ),
    ),
  );
});
