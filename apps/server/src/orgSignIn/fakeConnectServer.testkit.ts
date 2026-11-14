// @effect-diagnostics nodeBuiltinImport:off - a real HTTP server stands in for the connect server.
/**
 * A fake "Sign in with <organization>" server: the device flow, the one-click authorize redirect
 * (as a browser already signed in sees it) and bootstrap/sign-out endpoints the real one (P3
 * Cloud, or phi-hub) serves, with knobs for what the next answers are.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

export interface FakeConnectRequest {
  readonly path: string;
  readonly authorization: string | undefined;
  readonly body: Record<string, unknown>;
}

export interface FakeConnectServer {
  readonly url: string;
  readonly requests: FakeConnectRequest[];
  /** Polls answer `pending` this many times before `approved`. */
  pendingPolls: number;
  pollStatus: "approved" | "denied";
  bootstrapStatus: 200 | 401 | 503;
  tier: "engineer" | "staff";
  /** The key the device holds per the server; a matching key_sha256 means reuse. */
  issuedKeySha256: string | null;
  nextKey: string;
  gatewayModels: ReadonlyArray<string> | undefined;
  /** Sent with `api_key: null` when the request's `credential_sha256` already matches. */
  credentials: Array<{ readonly id: string; readonly env: string; readonly key: string }>;
  /**
   * exowatt: the bootstrap's `telemetry` (headers sent as `null` when the request's
   * `telemetry_headers_sha256` matches); undefined leaves the key out, as older P3 Cloud did.
   */
  telemetry:
    | {
        readonly enabled: boolean;
        readonly endpoint?: string | null;
        readonly protocol?: string | null;
        readonly headers?: string | null;
      }
    | undefined;
  /** The bootstrap's `policy`; undefined leaves the key out, as P3 Cloud before policies did. */
  policy: unknown;
  /** The organization's default model. */
  defaults: { readonly provider: string; readonly model: string };
  /** The person's `avatar_url`; undefined leaves the key out, as P3 Cloud before pictures did. */
  avatarUrl: string | undefined;
  /** device/start's `authorize_url`; undefined leaves it out, as P3 Cloud before one-click did. */
  authorizeUrl: string | undefined;
  /** What the authorize redirect carries instead of a code, such as `access_denied`. */
  authorizeError: string | null;
  /** Code exchanges that answer `slow_down` (the per-IP limit) before one goes through. */
  exchangeSlowDowns: number;
  /** Codes the authorize redirect issued, by code. */
  readonly issuedCodes: Map<
    string,
    { readonly redirectUri: string; readonly challenge: string; used: boolean }
  >;
  readonly close: () => Promise<void>;
}

const TOKEN = `phk_${"a".repeat(40)}`;

export const FAKE_CONNECT_TOKEN = TOKEN;

const sha256 = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const s256 = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("base64url");

export async function startFakeConnectServer(): Promise<FakeConnectServer> {
  const requests: FakeConnectRequest[] = [];
  const server = NodeHttp.createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk: Buffer) => {
      raw += chunk.toString("utf8");
    });
    request.on("end", () => {
      const body = raw.length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const url = new URL(request.url ?? "/", fake.url);
      const path = url.pathname;
      requests.push({ path, authorization: request.headers.authorization, body });
      const send = (status: number, json: unknown) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(json));
      };
      const authorized = request.headers.authorization === `Bearer ${TOKEN}`;
      switch (path) {
        case "/api/auth/device/start":
          return send(200, {
            device_code: "device-code-1",
            user_code: "ABCD-EFGH",
            verify_url: `${fake.url}/connect?code=ABCD-EFGH`,
            interval: 1,
            expires_in: 600,
            ...(fake.authorizeUrl === undefined ? {} : { authorize_url: fake.authorizeUrl }),
          });
        case "/api/auth/loopback": {
          const redirectUri = url.searchParams.get("redirect_uri") ?? "";
          if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(redirectUri)) {
            return send(400, { detail: "redirect_uri must be a loopback address" });
          }
          const back = new URL(redirectUri);
          back.searchParams.set("state", url.searchParams.get("state") ?? "");
          if (fake.authorizeError !== null) back.searchParams.set("error", fake.authorizeError);
          else {
            const code = `p3l_${fake.issuedCodes.size + 1}`;
            fake.issuedCodes.set(code, {
              redirectUri,
              challenge: url.searchParams.get("code_challenge") ?? "",
              used: false,
            });
            back.searchParams.set("code", code);
          }
          response.writeHead(302, { location: back.toString() });
          return response.end();
        }
        case "/api/auth/device/poll":
          if (body.grant_type === "authorization_code") {
            if (fake.exchangeSlowDowns > 0) {
              fake.exchangeSlowDowns -= 1;
              return send(200, { status: "slow_down", token: null });
            }
            const issued = fake.issuedCodes.get(String(body.code));
            if (
              issued === undefined ||
              issued.used ||
              issued.redirectUri !== body.redirect_uri ||
              issued.challenge !== s256(String(body.code_verifier))
            ) {
              return send(400, { error: "invalid_grant" });
            }
            issued.used = true;
            return send(200, { status: "approved", token: TOKEN });
          }
          if (fake.pendingPolls > 0) {
            fake.pendingPolls -= 1;
            return send(200, { status: "pending" });
          }
          return send(
            200,
            fake.pollStatus === "approved"
              ? { status: "approved", token: TOKEN }
              : { status: "denied" },
          );
        case "/api/connect/bootstrap": {
          if (!authorized || fake.bootstrapStatus === 401) {
            return send(401, { detail: "Not authenticated" });
          }
          if (fake.bootstrapStatus === 503) return send(503, { detail: "key service down" });
          const ready = fake.tier === "engineer";
          let apiKey: string | null = null;
          if (ready && body.key_sha256 !== fake.issuedKeySha256) {
            apiKey = fake.nextKey;
            fake.issuedKeySha256 = sha256(apiKey);
          }
          const held = (body.credential_sha256 ?? {}) as Record<string, unknown>;
          return send(200, {
            status: ready ? "ready" : "pending_approval",
            message: ready ? null : "Your access is waiting for approval.",
            person: {
              email: "ada@example.com",
              handle: "ada",
              display_name: "Ada Lovelace",
              ...(fake.avatarUrl === undefined ? {} : { avatar_url: fake.avatarUrl }),
            },
            tier: fake.tier,
            hub_url: fake.url,
            gateway: ready
              ? {
                  provider: "acme",
                  base_url: "http://127.0.0.1:9/gateway",
                  api_key: apiKey,
                  alias: "phi-dev-ada-p3-1a2b3c4d",
                  ...(fake.gatewayModels === undefined ? {} : { models: fake.gatewayModels }),
                }
              : null,
            credentials: ready
              ? fake.credentials.map((credential) => ({
                  id: credential.id,
                  provider: "typesafe",
                  env: credential.env,
                  base_url: "https://api.typesafe.example/v1",
                  model: "jev-latest",
                  api_key: held[credential.id] === sha256(credential.key) ? null : credential.key,
                  sha256: sha256(credential.key),
                }))
              : [],
            bundles: ["acme/gateway-models"],
            mcp_servers: [
              { name: "tickets", url: "https://tickets.example.com/mcp", auth: "oauth" },
            ],
            defaults: fake.defaults,
            refresh_after_seconds: 86_400,
            ...(fake.policy === undefined ? {} : { policy: fake.policy }),
            ...(fake.telemetry === undefined || !ready
              ? {}
              : {
                  telemetry: {
                    schema_version: 1,
                    enabled: fake.telemetry.enabled,
                    endpoint: fake.telemetry.endpoint ?? null,
                    protocol: fake.telemetry.protocol ?? null,
                    headers:
                      fake.telemetry.headers &&
                      body.telemetry_headers_sha256 !== sha256(fake.telemetry.headers)
                        ? fake.telemetry.headers
                        : null,
                    headers_sha256: fake.telemetry.headers ? sha256(fake.telemetry.headers) : null,
                  },
                }),
          });
        }
        case "/api/connect/signout":
          if (!authorized) return send(401, { detail: "Not authenticated" });
          return send(200, { revoked_gateway_key: true });
        default:
          return send(404, { detail: "Not Found" });
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as NodeNet.AddressInfo;
  const fake: FakeConnectServer = {
    url: `http://127.0.0.1:${port}`,
    requests,
    pendingPolls: 1,
    pollStatus: "approved",
    bootstrapStatus: 200,
    tier: "engineer",
    issuedKeySha256: null,
    nextKey: "sk-test-key-0001",
    gatewayModels: ["opus", "sonnet"],
    credentials: [],
    telemetry: undefined,
    policy: undefined,
    defaults: { provider: "acme", model: "opus" },
    avatarUrl: undefined,
    authorizeUrl: undefined,
    authorizeError: null,
    exchangeSlowDowns: 0,
    issuedCodes: new Map(),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
  return fake;
}
