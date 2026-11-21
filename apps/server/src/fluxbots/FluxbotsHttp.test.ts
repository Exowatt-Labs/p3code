// @effect-diagnostics-next-line nodeBuiltinImport:off -- a local server to redirect from.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as FluxbotsHttp from "./FluxbotsHttp.ts";

const TOKEN = "fxb_http_token";

const withRedirectingServer = Effect.acquireRelease(
  Effect.promise(
    () =>
      new Promise<{ readonly baseUrl: string; readonly landed: Array<string>; close: () => void }>(
        (resolve) => {
          const landed: Array<string> = [];
          const server = NodeHttp.createServer((request, response) => {
            if (request.url === "/landed") {
              landed.push(request.headers.authorization ?? "");
              response.writeHead(200, { "content-type": "application/json" }).end("{}");
              return;
            }
            response.writeHead(302, { location: "/landed" }).end();
          });
          server.listen(0, "127.0.0.1", () => {
            const port = (server.address() as NodeNet.AddressInfo).port;
            resolve({
              baseUrl: `http://127.0.0.1:${port}`,
              landed,
              close: () => server.close(),
            });
          });
        },
      ),
  ),
  (server) => Effect.sync(server.close),
);

describe("FluxbotsHttp (fetch)", () => {
  it.live("refuses a redirect instead of following it with the token", () =>
    Effect.gen(function* () {
      const server = yield* withRedirectingServer;
      const http = yield* FluxbotsHttp.FluxbotsHttpClient;
      const error = yield* Effect.flip(
        http.request({ method: "GET", url: `${server.baseUrl}/v1/bots`, token: TOKEN }),
      );
      expect(error.reason).toBe("network");
      expect(server.landed).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(FluxbotsHttp.layerFetch)),
  );

  it.live("never sends the token off the exowatt.com allowlist", () =>
    Effect.gen(function* () {
      const http = yield* FluxbotsHttp.FluxbotsHttpClient;
      for (const url of ["https://evil.example.com/v1/bots", "http://fluxbots.apps.exowatt.com"]) {
        const error = yield* Effect.flip(http.request({ method: "GET", url, token: TOKEN }));
        expect(error.detail).toContain("exowatt.com");
        expect(error.message).not.toContain(TOKEN);
      }
    }).pipe(Effect.provide(FluxbotsHttp.layerFetch)),
  );
});
