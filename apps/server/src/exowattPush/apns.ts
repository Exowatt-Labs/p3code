// @effect-diagnostics nodeBuiltinImport:off - APNs needs HTTP/2 (node:http2) and ES256 (node:crypto).
// exowatt: the server's own APNs client. Same provider-token JWT and request shape as the relay's
// `infra/relay/src/agentActivity/{apnsJwt,ApnsClient}.ts`, on Node built-ins: APNs speaks only
// HTTP/2, which the fetch-based HttpClient does not, and Node signs ES256 without @noble.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp2 from "node:http2";

import type { ExowattPushApnsEnvironment } from "@t3tools/contracts";

export interface ApnsCredentials {
  readonly teamId: string;
  readonly keyId: string;
  /** The .p8 file's PEM text. */
  readonly privateKey: string;
  /** The app's bundle id, sent as apns-topic. */
  readonly bundleId: string;
}

export interface ApnsDevice {
  readonly deviceId: string;
  readonly apnsToken: string;
  readonly apnsEnvironment: ExowattPushApnsEnvironment;
}

export interface ApnsDeliveryResult {
  readonly deviceId: string;
  readonly status: number | null;
  readonly reason: string | null;
  /** APNs says the token is dead: forget the device. */
  readonly unregister: boolean;
}

export const APNS_ORIGINS: Readonly<Record<ExowattPushApnsEnvironment, string>> = {
  production: "https://api.push.apple.com",
  sandbox: "https://api.sandbox.push.apple.com",
};

const REQUEST_TIMEOUT_MS = 10_000;
// APNs rejects tokens older than an hour and refreshes more often than every 20 minutes.
const JWT_REUSE_SECONDS = 50 * 60;

const base64Url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

export function makeApnsJwt(credentials: ApnsCredentials, issuedAtSeconds: number): string {
  const header = base64Url(JSON.stringify({ alg: "ES256", kid: credentials.keyId }));
  const claims = base64Url(JSON.stringify({ iss: credentials.teamId, iat: issuedAtSeconds }));
  const signature = NodeCrypto.sign("sha256", Buffer.from(`${header}.${claims}`), {
    key: credentials.privateKey.replace(/\\n/g, "\n"),
    dsaEncoding: "ieee-p1363",
  });
  return `${header}.${claims}.${base64Url(signature)}`;
}

const jwtCache = new Map<string, { readonly jwt: string; readonly issuedAt: number }>();

function providerToken(credentials: ApnsCredentials, nowSeconds: number): string {
  const key = `${credentials.teamId}:${credentials.keyId}:${NodeCrypto.createHash("sha256").update(credentials.privateKey).digest("hex")}`;
  const cached = jwtCache.get(key);
  if (cached && nowSeconds - cached.issuedAt < JWT_REUSE_SECONDS) return cached.jwt;
  const jwt = makeApnsJwt(credentials, nowSeconds);
  jwtCache.set(key, { jwt, issuedAt: nowSeconds });
  return jwt;
}

const isDeadToken = (status: number | null, reason: string | null) =>
  status === 410 || (status === 400 && reason === "BadDeviceToken");

function reasonOf(body: string): string | null {
  if (body.trim().length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === "object" && parsed !== null && "reason" in parsed) {
      return String(parsed.reason);
    }
  } catch {
    // Not JSON: keep the raw text.
  }
  return body.slice(0, 200);
}

function sendOne(
  session: NodeHttp2.ClientHttp2Session,
  headers: Readonly<Record<string, string>>,
  token: string,
  body: string,
): Promise<{ readonly status: number | null; readonly reason: string | null }> {
  return new Promise((resolve) => {
    const request = session.request({
      ":method": "POST",
      ":path": `/3/device/${token}`,
      "content-type": "application/json",
      ...headers,
    });
    let status: number | null = null;
    let text = "";
    request.setTimeout(REQUEST_TIMEOUT_MS, () => request.close(NodeHttp2.constants.NGHTTP2_CANCEL));
    request.on("response", (responseHeaders) => {
      status = Number(responseHeaders[":status"]);
    });
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      text += chunk;
    });
    request.on("close", () =>
      resolve({ status, reason: status === null ? "no response" : reasonOf(text) }),
    );
    request.on("error", (error) => resolve({ status: null, reason: error.message }));
    request.end(body);
  });
}

/**
 * Send one alert to every device, one HTTP/2 connection per APNs environment. Never rejects:
 * a transport failure is a result with a null status.
 */
export async function deliverApns(input: {
  readonly credentials: ApnsCredentials;
  readonly devices: ReadonlyArray<ApnsDevice>;
  readonly headers: Readonly<Record<string, string>>;
  readonly payload: unknown;
  readonly nowSeconds: number;
  readonly origins?: Readonly<Record<ExowattPushApnsEnvironment, string>>;
}): Promise<ReadonlyArray<ApnsDeliveryResult>> {
  const origins = input.origins ?? APNS_ORIGINS;
  const headers = {
    ...input.headers,
    authorization: `bearer ${providerToken(input.credentials, input.nowSeconds)}`,
    "apns-topic": input.credentials.bundleId,
  };
  const body = JSON.stringify(input.payload);
  const environments = [...new Set(input.devices.map((device) => device.apnsEnvironment))];
  const results = await Promise.all(
    environments.map(async (environment) => {
      const devices = input.devices.filter((device) => device.apnsEnvironment === environment);
      const session = NodeHttp2.connect(origins[environment]);
      const sessionError = new Promise<string>((resolve) =>
        session.once("error", (error) => resolve(error.message)),
      );
      try {
        return await Promise.all(
          devices.map(async (device) => {
            const outcome = await Promise.race([
              sendOne(session, headers, device.apnsToken, body),
              sessionError.then((reason) => ({ status: null, reason })),
            ]);
            return {
              deviceId: device.deviceId,
              ...outcome,
              unregister: isDeadToken(outcome.status, outcome.reason),
            };
          }),
        );
      } finally {
        session.close();
      }
    }),
  );
  return results.flat();
}
