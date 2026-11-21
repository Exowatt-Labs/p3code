// @effect-diagnostics extendsNativeError:off -- Plain-TypeScript errors, mapped at the Effect boundary (FluxbotsLink).
/**
 * The local link's HTTP door to FluxBots: bearer JSON requests and the SSE mailbox stream,
 * bounded, allowlisted and redirect-refusing. Promise-based so the link client's AbortSignals
 * reach it; the Bots sidebar uses `FluxbotsHttp`, on the same credential.
 *
 * @module FluxbotsApi
 */
import { isAllowedFluxbotsRequestUrl, redactFluxbotsSecrets } from "./FluxbotsConfig.ts";

export type FluxbotsApiFailure =
  | { readonly kind: "unauthorized" }
  /** A link route answered 404/410 with a JSON body: the link is gone (revoked). */
  | { readonly kind: "gone" }
  | { readonly kind: "http"; readonly status: number; readonly message: string }
  | { readonly kind: "network"; readonly message: string };

export class FluxbotsApiError extends Error {
  readonly failure: FluxbotsApiFailure;
  constructor(failure: FluxbotsApiFailure) {
    super(describeFluxbotsFailure(failure));
    this.name = "FluxbotsApiError";
    this.failure = failure;
  }
}

export function describeFluxbotsFailure(failure: FluxbotsApiFailure): string {
  switch (failure.kind) {
    case "unauthorized":
      return "FluxBots did not accept the token";
    case "gone":
      return "The link was revoked";
    case "http":
      return failure.message.length > 0
        ? `FluxBots answered ${failure.status}: ${failure.message}`
        : `FluxBots answered ${failure.status}`;
    case "network":
      return `Could not reach FluxBots (${failure.message})`;
  }
}

export interface FluxbotsSseEvent {
  readonly event: string | null;
  readonly data: string;
}

export interface FluxbotsApiOptions {
  readonly baseUrl: string;
  readonly token: string;
  readonly userAgent: string;
  readonly fetch?: typeof globalThis.fetch;
}

export interface FluxbotsRequestOptions {
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  readonly signal?: AbortSignal;
  /** Treat a JSON 404/410 as the link being gone (`/v1/me/links/:id/...` routes). */
  readonly linkRoute?: boolean;
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 20_000;
/** One response body, or one SSE line or event; past it the read or stream is dropped. */
const FLUXBOTS_MAX_READ_CHARS = 1024 * 1024;

export interface FluxbotsApi {
  readonly request: (
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: ReadonlyArray<string>,
    options?: FluxbotsRequestOptions,
  ) => Promise<unknown>;
  /** Opens an SSE stream; resolves once the response headers say 2xx. */
  readonly stream: (
    path: ReadonlyArray<string>,
    options: { readonly query?: Readonly<Record<string, string>>; readonly signal: AbortSignal },
  ) => Promise<AsyncIterable<FluxbotsSseEvent>>;
}

function parseJson(text: string): unknown {
  if (text.trim().length === 0) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function errorMessage(body: unknown): string {
  if (body === null || typeof body !== "object") return "";
  const record = body as Record<string, unknown>;
  const error = record["error"];
  if (typeof error === "string") return error;
  if (error !== null && typeof error === "object") {
    const nested = (error as Record<string, unknown>)["message"];
    if (typeof nested === "string") return nested;
  }
  return typeof record["message"] === "string" ? record["message"] : "";
}

/** Copper's rule: an HTML 404, or a framework's own "Route … not found", is a wrong address. */
function classifyFluxbotsRefusal(
  status: number,
  body: unknown,
  linkRoute: boolean,
): FluxbotsApiFailure {
  const message = redactFluxbotsSecrets(errorMessage(body)).slice(0, 200);
  if (status === 401) return { kind: "unauthorized" };
  if ((status === 404 || status === 410) && linkRoute && body !== null) {
    if (!message.startsWith("Route ")) return { kind: "gone" };
  }
  return { kind: "http", status, message };
}

const networkFailure = (error: unknown): FluxbotsApiError =>
  new FluxbotsApiError({
    kind: "network",
    message: redactFluxbotsSecrets(error instanceof Error ? error.message : String(error)),
  });

const tooLarge = (what: string) =>
  new FluxbotsApiError({ kind: "network", message: `${what} is over 1 MiB` });

async function readBoundedText(response: Response): Promise<string> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > FLUXBOTS_MAX_READ_CHARS) {
        await reader.cancel().catch(() => undefined);
        throw tooLarge("The FluxBots response");
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

/** Splits an SSE byte stream into events; comments and unknown fields are ignored. */
async function* parseSseStream(body: ReadableStream<Uint8Array>): AsyncGenerator<FluxbotsSseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let event: string | null = null;
  let data: Array<string> = [];
  let dataChars = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (line.length > FLUXBOTS_MAX_READ_CHARS) throw tooLarge("A FluxBots stream line");
        if (line.length === 0) {
          if (data.length > 0) yield { event, data: data.join("\n") };
          event = null;
          data = [];
          dataChars = 0;
          continue;
        }
        if (line.startsWith(":")) continue;
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        const raw = colon === -1 ? "" : line.slice(colon + 1);
        const value = raw.startsWith(" ") ? raw.slice(1) : raw;
        if (field === "data") {
          dataChars += value.length + 1;
          if (dataChars > FLUXBOTS_MAX_READ_CHARS) throw tooLarge("A FluxBots stream event");
          data.push(value);
        } else if (field === "event") event = value;
      }
      if (buffer.length > FLUXBOTS_MAX_READ_CHARS) throw tooLarge("A FluxBots stream line");
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export function createFluxbotsApi(options: FluxbotsApiOptions): FluxbotsApi {
  const doFetch = options.fetch ?? globalThis.fetch;
  const url = (path: ReadonlyArray<string>, query?: Readonly<Record<string, string>>) => {
    const target = new URL(`${options.baseUrl}/${path.map(encodeURIComponent).join("/")}`);
    for (const [key, value] of Object.entries(query ?? {})) target.searchParams.set(key, value);
    // The bearer token goes only to an allowlisted origin (https exowatt.com or loopback).
    if (!isAllowedFluxbotsRequestUrl(target.href)) {
      throw new FluxbotsApiError({
        kind: "network",
        message: "the FluxBots address must be https on exowatt.com",
      });
    }
    return target;
  };
  const headers = (extra: Record<string, string>) => ({
    Authorization: `Bearer ${options.token}`,
    "User-Agent": options.userAgent,
    ...extra,
  });

  const request: FluxbotsApi["request"] = async (method, path, requestOptions = {}) => {
    const timeout = AbortSignal.timeout(requestOptions.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const signal =
      requestOptions.signal === undefined
        ? timeout
        : AbortSignal.any([timeout, requestOptions.signal]);
    let response: Response;
    let text: string;
    try {
      response = await doFetch(url(path, requestOptions.query), {
        method,
        headers: headers(
          requestOptions.body === undefined
            ? { Accept: "application/json" }
            : { Accept: "application/json", "Content-Type": "application/json" },
        ),
        ...(requestOptions.body === undefined ? {} : { body: JSON.stringify(requestOptions.body) }),
        redirect: "error",
        signal,
      });
      text = await readBoundedText(response);
    } catch (error) {
      if (error instanceof FluxbotsApiError) throw error;
      throw networkFailure(error);
    }
    const body = parseJson(text);
    if (!response.ok) {
      throw new FluxbotsApiError(
        classifyFluxbotsRefusal(response.status, body, requestOptions.linkRoute === true),
      );
    }
    return body;
  };

  const stream: FluxbotsApi["stream"] = async (path, streamOptions) => {
    let response: Response;
    try {
      response = await doFetch(url(path, streamOptions.query), {
        method: "GET",
        headers: headers({ Accept: "text/event-stream", "Cache-Control": "no-cache" }),
        redirect: "error",
        signal: streamOptions.signal,
      });
    } catch (error) {
      if (error instanceof FluxbotsApiError) throw error;
      throw networkFailure(error);
    }
    if (!response.ok || response.body === null) {
      const text = await readBoundedText(response).catch(() => "");
      throw new FluxbotsApiError(classifyFluxbotsRefusal(response.status, parseJson(text), true));
    }
    return parseSseStream(response.body);
  };

  return { request, stream };
}
