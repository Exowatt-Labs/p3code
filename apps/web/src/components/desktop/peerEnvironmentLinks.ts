import {
  type EnvironmentId,
  EXOWATT_PEER_LINK_REVOKED_PHRASE,
  type ExowattPeerEnvironmentLink,
} from "@t3tools/contracts";

const RENEW_BEFORE_MS = 7 * 24 * 60 * 60 * 1_000;

export interface PeerLinkCandidate {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  /** From the saved catalog entry's target type (SSH or bearer-paired), not the live connection. */
  readonly eligible: boolean;
  readonly connected: boolean;
  /** The live prepared connection's origin, null while there is none. */
  readonly httpBaseUrl: string | null;
  /** Whether the live prepared connection holds a bearer session. */
  readonly bearer: boolean;
}

/**
 * The origin a link stores for this URL, or null when the environment is served below a path:
 * links are origin-only (the peer's `/mcp`), so a sub-path environment can't be linked.
 */
export function peerLinkOrigin(httpBaseUrl: string | null): string | null {
  if (httpBaseUrl === null) return null;
  let parsed: URL;
  try {
    parsed = new URL(httpBaseUrl);
  } catch {
    return null;
  }
  if (!/^\/*$/.test(parsed.pathname) || parsed.search !== "" || parsed.hash !== "") return null;
  return parsed.origin;
}

/** A candidate this desktop can mint a peer session on right now. */
export const canLinkNow = (candidate: PeerLinkCandidate): boolean =>
  candidate.eligible &&
  candidate.connected &&
  candidate.bearer &&
  peerLinkOrigin(candidate.httpBaseUrl) !== null;

/**
 * Upsert only while connected with a bearer; remove only when the saved entry is gone or its
 * target type is no longer eligible, never on a mere disconnect or app launch.
 */
export function planPeerEnvironmentLinks(input: {
  readonly primaryEnvironmentId: EnvironmentId;
  readonly catalogReady: boolean;
  readonly candidates: ReadonlyArray<PeerLinkCandidate>;
  readonly links: ReadonlyArray<ExowattPeerEnvironmentLink>;
  readonly now: number;
}): {
  readonly upsert: ReadonlyArray<PeerLinkCandidate>;
  readonly remove: ReadonlyArray<EnvironmentId>;
} {
  if (!input.catalogReady) return { upsert: [], remove: [] };
  const eligible = (candidate: PeerLinkCandidate | undefined) =>
    candidate !== undefined &&
    candidate.environmentId !== input.primaryEnvironmentId &&
    candidate.eligible;
  const byId = new Map(input.candidates.map((candidate) => [candidate.environmentId, candidate]));
  const links = new Map(input.links.map((link) => [link.environmentId, link]));
  return {
    upsert: input.candidates.filter((candidate) => {
      if (!eligible(candidate) || !canLinkNow(candidate)) return false;
      const link = links.get(candidate.environmentId);
      return (
        !link ||
        link.httpBaseUrl !== peerLinkOrigin(candidate.httpBaseUrl) ||
        link.lastError?.includes(EXOWATT_PEER_LINK_REVOKED_PHRASE) === true ||
        Date.parse(link.expiresAt) - input.now < RENEW_BEFORE_MS
      );
    }),
    remove: input.links
      .filter((link) => !eligible(byId.get(link.environmentId)))
      .map((link) => link.environmentId),
  };
}

/** The peer sessions to revoke on B: this primary's earlier links, never B's own current one. */
export function peerSessionsToRevoke<
  Session extends {
    readonly sessionId: string;
    readonly current: boolean;
    readonly client: { readonly label?: string };
  },
>(clients: ReadonlyArray<Session>, label: string): ReadonlyArray<Session["sessionId"]> {
  return clients
    .filter((entry) => !entry.current && entry.client.label === label)
    .map((entry) => entry.sessionId);
}

/**
 * What the reconciler acts on. The candidates atom yields a new object whenever any connection's
 * presentation changes; keying on this string keeps the reconcile effect from restarting (and
 * cancelling an in-flight mint) when nothing a link depends on changed.
 */
export function peerLinkCandidatesKey(input: {
  readonly isReady: boolean;
  readonly candidates: ReadonlyArray<PeerLinkCandidate>;
}): string {
  return JSON.stringify([
    input.isReady,
    input.candidates.map((candidate) => [
      candidate.environmentId,
      candidate.label,
      candidate.eligible,
      canLinkNow(candidate),
      peerLinkOrigin(candidate.httpBaseUrl),
    ]),
  ]);
}
