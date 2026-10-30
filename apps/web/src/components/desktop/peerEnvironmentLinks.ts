import type { EnvironmentId, ExowattPeerEnvironmentLink } from "@t3tools/contracts";

const RENEW_BEFORE_MS = 7 * 24 * 60 * 60 * 1_000;

export interface PeerLinkCandidate {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
  readonly httpBaseUrl: string | null;
  readonly bearer: boolean;
  readonly remote: boolean;
}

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
  const savedIds = new Set(input.candidates.map((candidate) => candidate.environmentId));
  const eligible = (candidate: PeerLinkCandidate) =>
    candidate.environmentId !== input.primaryEnvironmentId &&
    candidate.bearer &&
    candidate.remote &&
    candidate.httpBaseUrl !== null;
  const byId = new Map(input.candidates.map((candidate) => [candidate.environmentId, candidate]));
  const links = new Map(input.links.map((link) => [link.environmentId, link]));
  return {
    upsert: input.candidates.filter((candidate) => {
      if (!eligible(candidate) || !candidate.connected) return false;
      const link = links.get(candidate.environmentId);
      return (
        !link ||
        link.httpBaseUrl !== candidate.httpBaseUrl?.replace(/\/+$/, "") ||
        Date.parse(link.expiresAt) - input.now < RENEW_BEFORE_MS
      );
    }),
    remove: input.links
      .filter((link) => {
        const candidate = byId.get(link.environmentId);
        return (
          !savedIds.has(link.environmentId) || (candidate !== undefined && !eligible(candidate))
        );
      })
      .map((link) => link.environmentId),
  };
}
