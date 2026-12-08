// @effect-diagnostics nodeBuiltinImport:off - ES256 keys from node:crypto.
import * as NodeCrypto from "node:crypto";

import { describe, expect, it } from "@effect/vitest";

import { deliverApns, makeApnsJwt } from "./apns.ts";
import {
  fakeApns,
  type FakeApnsRequest,
  TOKEN_BAD,
  TOKEN_GONE,
  TOKEN_OK,
  TOKEN_TOPIC,
} from "./apnsFake.testkit.ts";

const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
const credentials = {
  teamId: "TEAM123456",
  keyId: "KEY1234567",
  privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  bundleId: "com.exowatt.p3code",
};

const verifyJwt = (jwt: string) => {
  const [header, claims, signature] = jwt.split(".");
  return {
    header: JSON.parse(Buffer.from(header!, "base64url").toString()),
    claims: JSON.parse(Buffer.from(claims!, "base64url").toString()),
    valid: NodeCrypto.verify(
      "sha256",
      Buffer.from(`${header}.${claims}`),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature!, "base64url"),
    ),
  };
};

describe("makeApnsJwt", () => {
  it("signs an ES256 provider token APNs can verify", () => {
    const jwt = verifyJwt(makeApnsJwt(credentials, 1_765_000_000));
    expect(jwt).toEqual({
      header: { alg: "ES256", kid: "KEY1234567" },
      claims: { iss: "TEAM123456", iat: 1_765_000_000 },
      valid: true,
    });
  });

  it("accepts a key stored with escaped newlines", () => {
    const escaped = { ...credentials, privateKey: credentials.privateKey.replace(/\n/g, "\\n") };
    expect(verifyJwt(makeApnsJwt(escaped, 1)).valid).toBe(true);
  });
});

describe("deliverApns", () => {
  it("sends over HTTP/2 per environment and flags dead tokens", async () => {
    const received: FakeApnsRequest[] = [];
    const production = await fakeApns("production", received);
    const sandbox = await fakeApns("sandbox", received);
    try {
      const results = await deliverApns({
        credentials,
        nowSeconds: 1_765_000_000,
        origins: { production: production.origin, sandbox: sandbox.origin },
        headers: {
          "apns-push-type": "alert",
          "apns-priority": "10",
          "apns-collapse-id": "thread-1",
        },
        payload: { aps: { alert: { title: "🙋 Fix login → reply", body: "Which one?" } } },
        devices: [
          { deviceId: "phone", apnsToken: TOKEN_OK, apnsEnvironment: "production" },
          { deviceId: "gone", apnsToken: TOKEN_GONE, apnsEnvironment: "production" },
          { deviceId: "bad", apnsToken: TOKEN_BAD, apnsEnvironment: "sandbox" },
          { deviceId: "topic", apnsToken: TOKEN_TOPIC, apnsEnvironment: "sandbox" },
        ],
      });

      expect(
        results.map(({ deviceId, status, reason, unregister }) => [
          deviceId,
          status,
          reason,
          unregister,
        ]),
      ).toEqual([
        ["phone", 200, null, false],
        ["gone", 410, "Unregistered", true],
        ["bad", 400, "BadDeviceToken", true],
        // Wrong topic is a config problem, not a dead token.
        ["topic", 400, "DeviceTokenNotForTopic", false],
      ]);

      const toPhone = received.find(
        (request) => request.headers[":path"] === `/3/device/${TOKEN_OK}`,
      );
      expect(toPhone?.name).toBe("production");
      expect(
        received.find((request) => request.headers[":path"] === `/3/device/${TOKEN_BAD}`)?.name,
      ).toBe("sandbox");
      expect(toPhone?.headers).toMatchObject({
        ":method": "POST",
        "apns-topic": "com.exowatt.p3code",
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-collapse-id": "thread-1",
      });
      const bearer = String(toPhone?.headers.authorization).replace(/^bearer /, "");
      expect(verifyJwt(bearer).valid).toBe(true);
      expect(JSON.parse(toPhone!.body)).toEqual({
        aps: { alert: { title: "🙋 Fix login → reply", body: "Which one?" } },
      });
    } finally {
      production.close();
      sandbox.close();
    }
  });

  it("reports an unreachable endpoint as a failed result, not a throw", async () => {
    const results = await deliverApns({
      credentials,
      nowSeconds: 1,
      origins: { production: "http://127.0.0.1:1", sandbox: "http://127.0.0.1:1" },
      headers: {},
      payload: {},
      devices: [{ deviceId: "phone", apnsToken: TOKEN_OK, apnsEnvironment: "production" }],
    });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ deviceId: "phone", status: null, unregister: false });
  });
});
