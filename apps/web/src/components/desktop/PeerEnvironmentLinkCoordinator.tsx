import { useAtomValue } from "@effect/atom-react";
import { bootstrapRemoteBearerSession } from "@t3tools/client-runtime/authorization";
import { executeAuthenticatedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environment-http-auth";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type EnvironmentId,
  exowattPeerSessionLabel,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { useEffect, useRef } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { PrimaryEnvironmentHttpClient } from "../../environments/primary/httpClient";
import { runPrimaryHttp, runtime } from "../../lib/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentPresentations } from "../../state/presentation";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { primaryServerSettingsAtom } from "../../state/server";
import { environmentSession, readPreparedConnection } from "../../state/session";
import {
  canLinkNow,
  peerLinkCandidatesKey,
  peerLinkOrigin,
  peerSessionsToRevoke,
  planPeerEnvironmentLinks,
  type PeerLinkCandidate,
} from "./peerEnvironmentLinks";

const PEER_SCOPES = [AuthOrchestrationReadScope, AuthOrchestrationOperateScope] as const;
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1_000;

const candidatesAtom = Atom.make((get) => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  const candidates: PeerLinkCandidate[] = [...catalog.entries].map(([environmentId, entry]) => {
    const prepared = Option.getOrNull(
      get(environmentSession.preparedConnectionValueAtom(environmentId)),
    );
    return {
      environmentId,
      label: entry.target.label,
      eligible:
        entry.target._tag === "SshConnectionTarget" ||
        entry.target._tag === "BearerConnectionTarget",
      connected:
        get(environmentPresentations.presentationAtom(environmentId))?.connection.phase ===
        "connected",
      httpBaseUrl: prepared?.httpBaseUrl ?? null,
      bearer: prepared?.httpAuthorization?._tag === "Bearer",
    };
  });
  return { isReady: catalog.isReady, candidates };
}).pipe(Atom.withLabel("web-peer-environment-link-candidates"));

function primaryPeers() {
  return runPrimaryHttp(
    PrimaryEnvironmentHttpClient.pipe(
      Effect.flatMap((client) => client.exowattPeerEnvironments.list({ headers: {} })),
    ),
  );
}

function removePrimaryPeer(environmentId: EnvironmentId) {
  return runPrimaryHttp(
    PrimaryEnvironmentHttpClient.pipe(
      Effect.flatMap((client) =>
        client.exowattPeerEnvironments.remove({ headers: {}, params: { environmentId } }),
      ),
    ),
  );
}

function upsertPrimaryPeer(input: {
  environmentId: EnvironmentId;
  label: string;
  httpBaseUrl: string;
  token: string;
  expiresAt: string;
}) {
  return runPrimaryHttp(
    PrimaryEnvironmentHttpClient.pipe(
      Effect.flatMap((client) =>
        client.exowattPeerEnvironments.upsert({ headers: {}, payload: input }),
      ),
    ),
  );
}

function bearerConnection(environmentId: EnvironmentId) {
  const prepared = readPreparedConnection(environmentId);
  return prepared?.httpAuthorization?._tag === "Bearer" ? prepared : null;
}

/** Best effort: revoke this primary's peer sessions on B, so at most one stays live. */
async function revokePeerSessions(environmentId: EnvironmentId, label: string) {
  const prepared = bearerConnection(environmentId);
  if (!prepared) return;
  try {
    const clients = await runtime.runPromise(
      executeAuthenticatedEnvironmentHttpRequest({
        prepared,
        signer: Option.none(),
        group: "auth",
        method: "GET",
        url: (urls) => urls.clients(),
        timeoutMs: 8_000,
        request: ({ client, headers }) => client.clients({ headers }),
      }),
    );
    for (const sessionId of peerSessionsToRevoke(clients, label)) {
      await runtime.runPromise(
        executeAuthenticatedEnvironmentHttpRequest({
          prepared,
          signer: Option.none(),
          group: "auth",
          method: "POST",
          url: (urls) => urls.revokeClient(),
          timeoutMs: 8_000,
          request: ({ client, headers }) =>
            client.revokeClient({ headers, payload: { sessionId } }),
        }),
      );
    }
  } catch {
    // Typed API errors may contain request details. Never log a bearer.
    console.debug("Peer environment session revocation skipped", environmentId);
  }
}

async function mintPeerSession(candidate: PeerLinkCandidate, peerLabel: string) {
  const prepared = bearerConnection(candidate.environmentId);
  if (!prepared || prepared.httpBaseUrl !== candidate.httpBaseUrl) return null;
  await revokePeerSessions(candidate.environmentId, peerLabel);
  const pairing = await runtime.runPromise(
    executeAuthenticatedEnvironmentHttpRequest({
      prepared,
      signer: Option.none(),
      group: "auth",
      method: "POST",
      url: (urls) => urls.pairingCredential(),
      timeoutMs: 8_000,
      request: ({ client, headers }) =>
        client.pairingCredential({
          headers,
          payload: { label: peerLabel, scopes: [...PEER_SCOPES] },
        }),
    }),
  );
  const session = await runtime.runPromise(
    bootstrapRemoteBearerSession({
      httpBaseUrl: prepared.httpBaseUrl,
      credential: pairing.credential,
      scopes: PEER_SCOPES,
    }),
  );
  if (
    session.token_type !== "Bearer" ||
    !Number.isFinite(session.expires_in) ||
    session.expires_in <= 0
  )
    return null;
  return {
    environmentId: candidate.environmentId,
    label: candidate.label,
    httpBaseUrl: peerLinkOrigin(candidate.httpBaseUrl)!,
    token: session.access_token,
    expiresAt: new Date(Date.now() + session.expires_in * 1_000).toISOString(),
  };
}

const linkingEnabled = () =>
  appAtomRegistry.get(primaryServerSettingsAtom).exowattCrossEnvironmentAgentTools;

/**
 * Mint a peer session on the candidate and hand it to the primary; never throws. A minted
 * session is revoked only when it can't be stored (setting turned off, primary refused it), never
 * because the desktop's connection state moved on meanwhile: that churn used to revoke every
 * session it minted, so no link ever stayed live.
 */
async function linkCandidate(
  candidate: PeerLinkCandidate,
  peerLabel: string,
): Promise<"continue" | "stop"> {
  const link = await mintPeerSession(candidate, peerLabel).catch(() => null);
  if (!link) return "continue";
  if (!linkingEnabled()) {
    await revokePeerSessions(candidate.environmentId, peerLabel);
    return "stop";
  }
  const stored = await upsertPrimaryPeer(link).then(
    () => true,
    () => false,
  );
  if (!stored) {
    // Don't orphan the session just minted on B. Never log a pairing credential or bearer.
    await revokePeerSessions(candidate.environmentId, peerLabel);
    console.debug("Peer environment link skipped", candidate.environmentId);
  }
  return "continue";
}

interface ReconcileInput {
  readonly primaryId: EnvironmentId;
  readonly catalog: {
    readonly isReady: boolean;
    readonly candidates: ReadonlyArray<PeerLinkCandidate>;
  };
  readonly peerLabel: string;
}

async function reconcilePeerLinks(input: ReconcileInput): Promise<void> {
  const { primaryId, catalog, peerLabel } = input;
  const current = await primaryPeers().catch(() => null);
  if (current === null) {
    console.debug("Peer environment link reconciliation skipped");
    return;
  }
  if (!current.enabled) return;
  const plan = planPeerEnvironmentLinks({
    primaryEnvironmentId: primaryId,
    catalogReady: catalog.isReady,
    candidates: catalog.candidates,
    links: current.links,
    now: Date.now(),
  });
  for (const environmentId of plan.remove) {
    await removePrimaryPeer(environmentId).catch(() => {
      console.debug("Peer environment link removal skipped", environmentId);
    });
    await revokePeerSessions(environmentId, peerLabel);
  }
  for (const candidate of plan.upsert) {
    if ((await linkCandidate(candidate, peerLabel)) === "stop") return;
  }
}

/**
 * One reconcile at a time for the whole app. Overlapping runs each revoked the sessions the
 * other had just minted (revoke-before-mint matches by label). A request while one runs queues
 * exactly one follow-up, which reads the latest inputs when it starts.
 */
let reconcileRunning = false;
let reconcileQueued = false;
function requestReconcile(latest: () => ReconcileInput | null) {
  if (reconcileRunning) {
    reconcileQueued = true;
    return;
  }
  const input = latest();
  if (!input || !linkingEnabled()) return;
  reconcileRunning = true;
  void reconcilePeerLinks(input).finally(() => {
    reconcileRunning = false;
    if (reconcileQueued) {
      reconcileQueued = false;
      requestReconcile(latest);
    }
  });
}

/** Only the desktop host can hand the primary a route it can actually reach. */
export function PeerEnvironmentLinkCoordinator() {
  const primaryId = useAtomValue(primaryEnvironmentIdAtom);
  const enabled = useAtomValue(primaryServerSettingsAtom).exowattCrossEnvironmentAgentTools;
  const catalog = useAtomValue(candidatesAtom);
  const candidatesKey = peerLinkCandidatesKey(catalog);

  const wasEnabled = useRef(false);
  const latest = useRef<ReconcileInput | null>(null);
  const primaryLabel =
    catalog.candidates.find((candidate) => candidate.environmentId === primaryId)?.label ??
    "P3 Code";
  // Runs before the reconcile effect below, so a queued reconcile always reads current inputs.
  // oxlint-disable-next-line t3code/react-effect-budget -- Keep the reconciler's inputs current without restarting it.
  useEffect(() => {
    latest.current =
      primaryId && catalog.isReady
        ? {
            primaryId,
            catalog,
            peerLabel: exowattPeerSessionLabel({ label: primaryLabel, environmentId: primaryId }),
          }
        : null;
  });

  // oxlint-disable-next-line t3code/react-effect-budget -- Sync the primary's peer links with live desktop connections and periodic expiry.
  useEffect(() => {
    const input = latest.current;
    if (!input) return;
    if (!enabled) {
      // Turning the setting off: the primary drops its links; retire the sessions on B too.
      if (wasEnabled.current) {
        for (const candidate of input.catalog.candidates) {
          if (candidate.environmentId !== input.primaryId && canLinkNow(candidate)) {
            void revokePeerSessions(candidate.environmentId, input.peerLabel);
          }
        }
      }
      wasEnabled.current = false;
      return;
    }
    wasEnabled.current = true;
    const read = () => latest.current;
    requestReconcile(read);
    const interval = setInterval(() => requestReconcile(read), CHECK_INTERVAL_MS);
    return () => clearInterval(interval);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Re-run only when link-relevant state changes; inputs are read from `latest`.
  }, [enabled, primaryId, primaryLabel, candidatesKey]);
  return null;
}
