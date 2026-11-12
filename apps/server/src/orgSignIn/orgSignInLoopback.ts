// @effect-diagnostics nodeBuiltinImport:off - a loopback HTTP listener and PKCE for one-click sign-in.
/**
 * exowatt: one-click "Sign in with <organization>" (RFC 8252 loopback redirect, RFC 7636 PKCE):
 * the sign-in server sends the browser back to 127.0.0.1 here with a one-time code that only this
 * machine's PKCE verifier redeems, and only a request with this sign-in's random `state` counts.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

/** What the browser brought back: a code to exchange, or the sign-in server's error. */
export type LoopbackCallback =
  | { readonly kind: "code"; readonly code: string }
  /** `description` is the sign-in server's own untrusted text, cut short. */
  | { readonly kind: "error"; readonly error: string; readonly description: string | null };

/** What the browser tab says once the callback is handled. */
export interface LoopbackOutcome {
  readonly ok: boolean;
  readonly message: string;
}

export interface LoopbackListener {
  /** The sign-in server's authorize URL with this sign-in's parameters: what the browser opens. */
  readonly authorizeUrl: string;
  readonly redirectUri: string;
  readonly codeVerifier: string;
  /** Stops listening; a callback already being answered still gets its page. */
  readonly close: () => void;
}

const CALLBACK_PATH = "/callback";
const MAX_DEVICE_NAME = 120;
const MAX_PARAM = 4096;

const randomToken = () => NodeCrypto.randomBytes(32).toString("base64url");

export const pkceChallenge = (verifier: string) =>
  NodeCrypto.createHash("sha256").update(verifier).digest("base64url");

const sameText = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && NodeCrypto.timingSafeEqual(left, right);
};

const printable = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * The authorize URL the sign-in server sent, when this machine can use it: on the sign-in
 * server's own origin, over https (or http on this machine, for testing).
 */
export function usableAuthorizeUrl(raw: string | null | undefined, connectUrl: string) {
  if (!raw || !URL.canParse(raw) || !URL.canParse(connectUrl)) return null;
  const url = new URL(raw);
  const secure =
    url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname));
  return secure && url.origin === new URL(connectUrl).origin ? url : null;
}

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char,
  );

/** A self-contained page: no scripts, no external assets, light and dark. */
export function loopbackPage(title: string, detail: string): string {
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light dark">',
    `<title>${escapeHtml(title)}</title>`,
    "<style>",
    "body{margin:0;min-height:100vh;display:grid;place-items:center;background:Canvas;color:CanvasText;",
    'font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}',
    "main{max-width:28rem;padding:2rem;text-align:center}",
    "h1{margin:0 0 .5rem;font-size:1.25rem;font-weight:600}",
    "p{margin:0;opacity:.75}",
    "</style></head>",
    `<body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p></main></body></html>`,
    "",
  ].join("\n");
}

function sendPage(
  response: NodeHttp.ServerResponse,
  status: number,
  title: string,
  detail: string,
): void {
  const body = loopbackPage(title, detail);
  response.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "content-security-policy":
      "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    connection: "close",
  });
  response.end(body);
}

const NOT_CONNECTED = "P3 Code is not connected";

/**
 * Listen on 127.0.0.1 (a free port) for the browser coming back from `authorizeUrl`. The first
 * request with this sign-in's `state` goes to `onCallback`, whose outcome becomes the page, then
 * the listener closes; any other request gets an error page and changes nothing.
 */
export async function openLoopbackListener(input: {
  readonly authorizeUrl: URL;
  readonly deviceName: string;
  readonly deviceId: string;
  readonly onCallback: (callback: LoopbackCallback) => Promise<LoopbackOutcome>;
}): Promise<LoopbackListener> {
  const state = randomToken();
  const codeVerifier = randomToken();
  let port = 0;
  let answered = false;
  const server = NodeHttp.createServer();
  const close = () => {
    server.close();
    server.closeIdleConnections();
  };
  server.on("request", (request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) => {
    // A page from another origin rebinding a name to 127.0.0.1 still sends its own Host.
    const host = request.headers.host ?? "";
    if (
      request.method !== "GET" ||
      (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)
    ) {
      return sendPage(response, 400, NOT_CONNECTED, "This page is not part of signing in.");
    }
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
    if (url.pathname !== CALLBACK_PATH) {
      return sendPage(response, 404, NOT_CONNECTED, "This page is not part of signing in.");
    }
    const returned = url.searchParams.get("state") ?? "";
    if (!sameText(returned, state)) {
      return sendPage(
        response,
        400,
        NOT_CONNECTED,
        "This sign-in link is not from this P3 Code. Start signing in again from P3 Code.",
      );
    }
    if (answered) {
      return sendPage(response, 409, "Already finished", "You can close this tab.");
    }
    answered = true;
    const code = url.searchParams.get("code");
    const error = url.searchParams.get("error");
    const description = url.searchParams.get("error_description");
    const callback: LoopbackCallback =
      error === null && code !== null && code.length > 0 && code.length <= MAX_PARAM
        ? { kind: "code", code }
        : {
            kind: "error",
            error: (error ?? "invalid_request").slice(0, 64),
            description: description === null ? null : printable(description).slice(0, 200),
          };
    response.on("close", close);
    input
      .onCallback(callback)
      .catch(() => ({ ok: false, message: "Something went wrong. Try again from P3 Code." }))
      .then((outcome) =>
        outcome.ok
          ? sendPage(response, 200, "P3 Code is connected", outcome.message)
          : sendPage(response, 400, NOT_CONNECTED, outcome.message),
      );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  // A late socket error must not crash the server process.
  server.on("error", () => undefined);
  port = (server.address() as NodeNet.AddressInfo).port;
  const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
  const authorizeUrl = new URL(input.authorizeUrl);
  for (const [name, value] of [
    ["response_type", "code"],
    ["redirect_uri", redirectUri],
    ["state", state],
    ["code_challenge", pkceChallenge(codeVerifier)],
    ["code_challenge_method", "S256"],
    ["device_name", input.deviceName.slice(0, MAX_DEVICE_NAME)],
    ["device_id", input.deviceId],
  ] as const) {
    authorizeUrl.searchParams.set(name, value);
  }
  return { authorizeUrl: authorizeUrl.toString(), redirectUri, codeVerifier, close };
}
