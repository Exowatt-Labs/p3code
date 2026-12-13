import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  ConnectionBlockedError,
  RelayConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";
import {
  isServerNetworkAccessible,
  repairPairingHost,
  resolveCurrentOriginPairingUrl,
  selectQrEndpointOption,
  togglePairingScopeSelection,
} from "./ConnectionsSettings.logic";

describe("togglePairingScopeSelection", () => {
  it.each([
    {
      label: "adds terminal:read when terminal:operate is selected",
      current: ["orchestration:read"],
      scope: "terminal:operate",
      checked: true,
      expected: ["orchestration:read", "terminal:operate", "terminal:read"],
    },
    {
      label: "drops terminal:operate when terminal:read is cleared",
      current: ["terminal:read", "terminal:operate", "relay:read"],
      scope: "terminal:read",
      checked: false,
      expected: ["relay:read"],
    },
    {
      label: "toggles unrelated scopes on their own",
      current: ["terminal:read"],
      scope: "filesystem:read",
      checked: true,
      expected: ["terminal:read", "filesystem:read"],
    },
  ] as const)("$label", ({ current, scope, checked, expected }) => {
    expect(togglePairingScopeSelection(current, scope, checked)).toEqual(expected);
  });
});

describe("resolveCurrentOriginPairingUrl", () => {
  it.each([
    ["t3code://app/settings/connections", null],
    ["http://127.0.0.1:3774/settings", null],
    ["https://host.example.ts.net/settings", "https://host.example.ts.net/pair#token=abc"],
  ])("from %s", (href, expected) => {
    expect(resolveCurrentOriginPairingUrl("abc", href)).toBe(expected);
  });
});

describe("selectQrEndpointOption", () => {
  const options = [
    {
      id: "desktop-loopback:4780",
      preferenceKey: "desktop-core:loopback:http",
      qrShareable: false,
    },
    {
      id: "tailscale-ip:http://100.84.12.7:4780",
      preferenceKey: "tailscale:ip:http",
      qrShareable: true,
    },
    {
      id: "tailscale-ip:http://100.84.12.8:4780",
      preferenceKey: "tailscale:ip:http",
      qrShareable: true,
    },
    {
      id: "desktop-lan:http://192.168.1.42:4780",
      preferenceKey: "desktop-core:lan:http",
      qrShareable: true,
    },
  ];

  it("skips non-QR-shareable options in the fallback so the panel never opens on loopback", () => {
    expect(selectQrEndpointOption(options, "tailscale-ip:gone", "nope")?.id).toBe(
      "tailscale-ip:http://100.84.12.7:4780",
    );
  });
});

describe("isServerNetworkAccessible", () => {
  const served = [{ kind: "tailnet", httpBaseUrl: "https://host.example.ts.net:8443/" }] as const;
  it.each([
    { authPolicy: "remote-reachable", directEndpoints: undefined, expected: true },
    { authPolicy: "loopback-browser", directEndpoints: undefined, expected: false },
    { authPolicy: "loopback-browser", directEndpoints: served, expected: true },
  ] as const)("$authPolicy with $directEndpoints.length endpoints", (row) => {
    expect(isServerNetworkAccessible(row)).toBe(row.expected);
  });
});

describe("repairPairingHost", () => {
  const environmentId = EnvironmentId.make("devbox");
  const base = { environmentId, label: "devbox", connectionId: "bearer:devbox" };
  const paired = {
    target: new BearerConnectionTarget(base),
    profile: Option.some(
      new BearerConnectionProfile({
        ...base,
        httpBaseUrl: "http://devbox.tail.ts.net:3773/",
        wsBaseUrl: "ws://devbox.tail.ts.net:3773/",
      }),
    ),
    enabled: true,
  };
  const refused = (fields: Partial<ConstructorParameters<typeof ConnectionBlockedError>[0]>) =>
    new ConnectionBlockedError({
      reason: "authentication",
      detail: "The environment credential is invalid.",
      hop: "server",
      via: "direct",
      ...fields,
    });

  it("offers the paired address when the host refuses the saved pairing", () => {
    expect(repairPairingHost(paired, refused({}))).toBe("http://devbox.tail.ts.net:3773/");
  });

  it.each([
    ["no failure", paired, null],
    ["a missing scope", paired, refused({ reason: "permission" })],
    ["a T3 Connect sign-in", paired, refused({ hop: "relay" })],
    ["a refusal over the relay", paired, refused({ via: "relay" })],
    ["a clock off on either side", paired, refused({ failureCause: "clock_skew" })],
    [
      "an environment with only a relay route",
      {
        target: new RelayConnectionTarget({ environmentId, label: "devbox" }),
        profile: Option.none(),
        enabled: true,
      },
      refused({}),
    ],
  ])("offers nothing for %s", (_name, entry, failure) => {
    expect(repairPairingHost(entry, failure)).toBeNull();
  });
});
