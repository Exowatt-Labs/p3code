import type { EnvironmentId, ExowattPeerEnvironmentLink } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { planPeerEnvironmentLinks, type PeerLinkCandidate } from "./peerEnvironmentLinks";

const primary = "primary" as EnvironmentId;
const ssh = "ssh" as EnvironmentId;
const paired = "paired" as EnvironmentId;
const relay = "relay" as EnvironmentId;
const now = Date.parse("2026-10-30T00:00:00.000Z");
const expiry = (days: number) => new Date(now + days * 24 * 60 * 60 * 1_000).toISOString();
const candidate = (
  environmentId: EnvironmentId,
  overrides: Partial<PeerLinkCandidate> = {},
): PeerLinkCandidate => ({
  environmentId,
  label: environmentId,
  connected: true,
  httpBaseUrl: "http://127.0.0.1:4000",
  bearer: true,
  remote: true,
  ...overrides,
});
const link = (
  environmentId: EnvironmentId,
  expiresAt = expiry(8),
  httpBaseUrl = "http://127.0.0.1:4000",
): ExowattPeerEnvironmentLink => ({
  environmentId,
  label: environmentId,
  httpBaseUrl,
  linkedAt: expiry(-1),
  expiresAt,
  lastError: null,
});

const plan = (
  candidates: ReadonlyArray<PeerLinkCandidate>,
  links: ReadonlyArray<ExowattPeerEnvironmentLink>,
  catalogReady = true,
) =>
  planPeerEnvironmentLinks({ primaryEnvironmentId: primary, catalogReady, candidates, links, now });

describe("desktop peer environment link planning", () => {
  it("links only connected bearer SSH or paired remote candidates", () => {
    expect(
      plan(
        [
          candidate(primary),
          candidate(ssh),
          candidate(paired),
          candidate(relay, { bearer: false, remote: false }),
          candidate("cookie" as EnvironmentId, { bearer: false }),
          candidate("offline" as EnvironmentId, { connected: false }),
        ],
        [],
      ),
    ).toEqual({ upsert: [candidate(ssh), candidate(paired)], remove: [] });
  });

  it("keeps valid links, renews when fewer than seven days remain or tunnel URL moves", () => {
    const sshMoved = candidate(ssh, { httpBaseUrl: "http://127.0.0.1:5000/" });
    expect(plan([sshMoved, candidate(paired)], [link(ssh), link(paired, expiry(6))])).toEqual({
      upsert: [sshMoved, candidate(paired)],
      remove: [],
    });
    expect(plan([candidate(ssh)], [link(ssh, expiry(7))])).toEqual({ upsert: [], remove: [] });
    expect(plan([candidate(ssh, { connected: false })], [link(ssh, expiry(2))])).toEqual({
      upsert: [],
      remove: [],
    });
  });

  it("removes deleted or no-longer-bearer environments, but not during catalog hydration", () => {
    const candidates = [candidate(ssh), candidate(relay, { bearer: false, remote: false })];
    const links = [link(ssh), link(relay), link(paired)];
    expect(plan(candidates, links)).toEqual({ upsert: [], remove: [relay, paired] });
    expect(plan([], links, false)).toEqual({ upsert: [], remove: [] });
  });
});
