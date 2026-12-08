import { describe, expect, it } from "vite-plus/test";

import { exowattPushSync } from "./exowattPush";
import { extractAgentNotificationDeepLink } from "./notificationPayload";

const TOKEN = "a1".repeat(32);
const base = {
  deviceId: "device-1",
  label: "Collin's iPhone",
  bundleId: "com.exowatt.p3code",
  apnsToken: TOKEN,
  permissionGranted: true,
  enabledPreference: undefined,
  development: false,
} as const;

describe("exowattPushSync", () => {
  it("registers a TestFlight build for production APNs once iOS allows pushes", () => {
    expect(exowattPushSync(base)).toEqual({
      _tag: "register",
      input: {
        deviceId: "device-1",
        label: "Collin's iPhone",
        apnsToken: TOKEN,
        bundleId: "com.exowatt.p3code",
        apnsEnvironment: "production",
        enabled: true,
      },
    });
  });

  it("uses sandbox APNs for debug builds", () => {
    const sync = exowattPushSync({ ...base, development: true });
    expect(sync._tag === "register" && sync.input.apnsEnvironment).toBe("sandbox");
  });

  it("unregisters when the app switch is off or iOS permission is gone", () => {
    const unregister = { _tag: "unregister", input: { deviceId: "device-1" } };
    expect(exowattPushSync({ ...base, enabledPreference: false })).toEqual(unregister);
    expect(exowattPushSync({ ...base, permissionGranted: false })).toEqual(unregister);
    expect(exowattPushSync({ ...base, permissionGranted: false, apnsToken: null })).toEqual(
      unregister,
    );
  });

  it("waits for a valid token and bundle id", () => {
    expect(exowattPushSync({ ...base, apnsToken: null })._tag).toBe("skip");
    expect(exowattPushSync({ ...base, apnsToken: "not-hex" })._tag).toBe("skip");
    expect(exowattPushSync({ ...base, bundleId: undefined })._tag).toBe("skip");
  });

  it("trims the token and falls back to a generic label", () => {
    const sync = exowattPushSync({ ...base, apnsToken: ` ${TOKEN}\n`, label: "  " });
    expect(sync._tag === "register" && [sync.input.apnsToken, sync.input.label]).toEqual([
      TOKEN,
      "iPhone",
    ]);
  });
});

describe("server push payload", () => {
  it("opens the pushed thread", () => {
    // Shape of apps/server/src/exowattPush/pushPolicy.ts: Expo exposes userInfo.body as data.
    const response = {
      notification: {
        request: {
          identifier: "push-1",
          content: {
            data: {
              environmentId: "env 1",
              threadId: "thread-1",
              deepLink: "/threads/env%201/thread-1",
              level: 4,
            },
          },
        },
      },
    };
    expect(extractAgentNotificationDeepLink(response)).toBe("/threads/env%201/thread-1");
  });
});
