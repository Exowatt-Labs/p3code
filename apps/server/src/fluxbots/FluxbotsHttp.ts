/**
 * The one HTTP door the FluxBots integration uses: bearer-authenticated JSON requests to the
 * FluxBots service's `/v1/*` routes. Behind a service so `FluxbotsService` is tested against
 * fixtures rather than the network.
 *
 * @module FluxbotsHttp
 */
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { isAllowedFluxbotsRequestUrl } from "./FluxbotsConfig.ts";

const FLUXBOTS_HTTP_TIMEOUT = Duration.seconds(15);

export interface FluxbotsHttpRequest {
  readonly method: "GET" | "POST";
  readonly url: string;
  readonly token: string;
  readonly body?: unknown;
}

export interface FluxbotsHttpResponse {
  readonly status: number;
  /** Parsed JSON body, or `null` when the body was empty or not JSON. */
  readonly json: unknown;
}

export class FluxbotsHttpError extends Schema.TaggedError<FluxbotsHttpError>()(
  "FluxbotsHttpError",
  {
    url: Schema.String,
    reason: Schema.Literals(["network", "timeout"]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `FluxBots request to ${this.url} failed (${this.reason}): ${this.detail}`;
  }
}
const isFluxbotsHttpError = Schema.is(FluxbotsHttpError);

export class FluxbotsHttpClient extends Context.Service<
  FluxbotsHttpClient,
  {
    readonly request: (
      input: FluxbotsHttpRequest,
    ) => Effect.Effect<FluxbotsHttpResponse, FluxbotsHttpError>;
  }
>()("t3/fluxbots/FluxbotsHttp/FluxbotsHttpClient") {}

const decodeLenientJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const parseJson = (text: string): unknown =>
  text.trim().length === 0 ? null : Option.getOrElse(decodeLenientJson(text), () => null);

const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;

  const request: FluxbotsHttpClient["Service"]["request"] = (input) =>
    // The bearer token goes only to an allowlisted origin, and a redirect elsewhere is refused
    // rather than followed with it.
    !isAllowedFluxbotsRequestUrl(input.url)
      ? Effect.fail(
          new FluxbotsHttpError({
            url: input.url,
            reason: "network",
            detail: "the FluxBots address must be https on exowatt.com",
          }),
        )
      : requestAllowed(input);

  const requestAllowed: FluxbotsHttpClient["Service"]["request"] = (input) =>
    httpClient
      .execute(
        HttpClientRequest.make(input.method)(input.url).pipe(
          HttpClientRequest.bearerToken(input.token),
          HttpClientRequest.acceptJson,
          input.body === undefined
            ? (self: HttpClientRequest.HttpClientRequest) => self
            : HttpClientRequest.bodyJsonUnsafe(input.body),
        ),
      )
      .pipe(
        Effect.flatMap((response) =>
          response.text.pipe(
            Effect.map(
              (text) =>
                ({ status: response.status, json: parseJson(text) }) satisfies FluxbotsHttpResponse,
            ),
          ),
        ),
        Effect.mapError(
          (error) =>
            new FluxbotsHttpError({ url: input.url, reason: "network", detail: error.message }),
        ),
        Effect.timeoutOrElse({
          duration: FLUXBOTS_HTTP_TIMEOUT,
          orElse: () =>
            Effect.fail(
              new FluxbotsHttpError({
                url: input.url,
                reason: "timeout",
                detail: `No response within ${Duration.toSeconds(FLUXBOTS_HTTP_TIMEOUT)}s.`,
              }),
            ),
        }),
        Effect.scoped,
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      );

  return FluxbotsHttpClient.of({ request });
});

export const layerFetch = Layer.effect(FluxbotsHttpClient, make).pipe(
  Layer.provide(FetchHttpClient.layer),
);

/** Test double: answers each request from a routing function. */
export function layerFromFixtures(
  respond: (input: FluxbotsHttpRequest) => FluxbotsHttpResponse | FluxbotsHttpError,
  onRequest?: (input: FluxbotsHttpRequest) => void,
) {
  return Layer.succeed(
    FluxbotsHttpClient,
    FluxbotsHttpClient.of({
      request: Effect.fn("FluxbotsHttp.fixtureRequest")(function* (input) {
        onRequest?.(input);
        const result = respond(input);
        if (isFluxbotsHttpError(result)) return yield* result;
        return result;
      }),
    }),
  );
}
