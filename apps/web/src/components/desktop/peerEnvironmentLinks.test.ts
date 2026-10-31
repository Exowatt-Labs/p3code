import type { EnvironmentId, ExowattPeerEnvironmentLink } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  peerLinkCandidatesKey,
  peerSessionsToRevoke,
  planPeerEnvironmentLinks,
  type PeerLinkCandidate,
} from "./peerEnvironmentLinks";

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
  eligible: true,
  connected: true,
  httpBaseUrl: "http://127.0.0.1:4000",
  bearer: true,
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
  it("re-links a link whose session the peer rejected, but not one with another error", () => {
    const revoked = {
      ...link(ssh),
      lastError: "link to ssh expired or was revoked; reopen the P3 desktop app to re-link",
    };
    const unreachable = { ...link(paired), lastError: "environment paired is unreachable (x)" };
    expect(
      plan([candidate(ssh), candidate(paired)], [revoked, unreachable]).upsert.map(
        (entry) => entry.environmentId,
      ),
    ).toEqual([ssh]);
  });

  it("keys the reconciler only on what a link depends on", () => {
    const base = { isReady: true, candidates: [candidate(ssh)] };
    // Same link-relevant state with a different object identity and a non-canonical URL.
    expect(
      peerLinkCandidatesKey({
        isReady: true,
        candidates: [candidate(ssh, { httpBaseUrl: "http://127.0.0.1:4000/" })],
      }),
    ).toBe(peerLinkCandidatesKey(base));
    expect(
      peerLinkCandidatesKey({ isReady: true, candidates: [candidate(ssh, { connected: false })] }),
    ).not.toBe(peerLinkCandidatesKey(base));
  });

  it("links only connected bearer SSH or paired remote candidates", () => {
    expect(
      plan(
        [
          candidate(primary),
          candidate(ssh),
          candidate(paired),
          candidate(relay, { eligible: false }),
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

  it("keeps a link while its environment is disconnected or not yet prepared", () => {
    const disconnected = candidate(ssh, { connected: false, bearer: false, httpBaseUrl: null });
    expect(plan([disconnected], [link(ssh)])).toEqual({ upsert: [], remove: [] });
  });

  it("removes a link when its saved environment is deleted", () => {
    expect(plan([candidate(paired)], [link(ssh), link(paired)])).toEqual({
      upsert: [],
      remove: [ssh],
    });
  });

  it("removes a link when the saved target type stops being SSH or bearer", () => {
    expect(plan([candidate(ssh, { eligible: false })], [link(ssh)])).toEqual({
      upsert: [],
      remove: [ssh],
    });
  });

  it("compares a link against the candidate's origin, so a non-canonical URL doesn't re-mint", () => {
    expect(
      plan(
        [candidate(ssh, { httpBaseUrl: "HTTP://127.0.0.1:4000//" }), candidate(paired)],
        [link(ssh), link(paired, expiry(8), "https://devbox.example")],
      ),
    ).toEqual({ upsert: [candidate(paired)], remove: [] });
    expect(
      plan(
        [candidate(paired, { httpBaseUrl: "https://devbox.example:443/" })],
        [link(paired, expiry(8), "https://devbox.example")],
      ),
    ).toEqual({ upsert: [], remove: [] });
  });

  it("never mints for an environment served below a path", () => {
    const subPath = candidate(ssh, { httpBaseUrl: "https://gateway.example/p3" });
    expect(plan([subPath], [])).toEqual({ upsert: [], remove: [] });
    expect(plan([subPath], [link(ssh, expiry(8), "https://gateway.example")])).toEqual({
      upsert: [],
      remove: [],
    });
  });

  it("does nothing during catalog hydration", () => {
    expect(plan([], [link(ssh), link(paired)], false)).toEqual({ upsert: [], remove: [] });
  });

  it("revokes only this primary's earlier peer sessions", () => {
    const label = "p3-peer:Mac (primary)";
    expect(
      peerSessionsToRevoke(
        [
          { sessionId: "old", current: false, client: { label } },
          { sessionId: "desktop", current: true, client: { label } },
          { sessionId: "other-mac", current: false, client: { label: "p3-peer:Mac (other)" } },
          { sessionId: "browser", current: false, client: {} },
        ],
        label,
      ),
    ).toEqual(["old"]);
  });
});
