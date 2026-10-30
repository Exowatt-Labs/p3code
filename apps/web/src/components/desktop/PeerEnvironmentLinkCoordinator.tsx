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
    httpBaseUrl: candidate.httpBaseUrl!,
    token: session.access_token,
    expiresAt: new Date(Date.now() + session.expires_in * 1_000).toISOString(),
  };
}

/** Only the desktop host can hand the primary a route it can actually reach. */
export function PeerEnvironmentLinkCoordinator() {
  const primaryId = useAtomValue(primaryEnvironmentIdAtom);
  const enabled = useAtomValue(primaryServerSettingsAtom).exowattCrossEnvironmentAgentTools;
  const catalog = useAtomValue(candidatesAtom);

  const wasEnabled = useRef(false);
  const primaryLabel =
    catalog.candidates.find((candidate) => candidate.environmentId === primaryId)?.label ??
    "P3 Code";

  // oxlint-disable-next-line t3code/react-effect-budget -- Sync the primary's peer links with live desktop connections and periodic expiry.
  useEffect(() => {
    if (!primaryId || !catalog.isReady) return;
    const peerLabel = exowattPeerSessionLabel({ label: primaryLabel, environmentId: primaryId });
    if (!enabled) {
      // Turning the setting off: the primary drops its links; retire the sessions on B too.
      if (wasEnabled.current) {
        for (const candidate of catalog.candidates) {
          if (candidate.environmentId !== primaryId && canLinkNow(candidate)) {
            void revokePeerSessions(candidate.environmentId, peerLabel);
          }
        }
      }
      wasEnabled.current = false;
      return;
    }
    wasEnabled.current = true;
    let cancelled = false;
    let running = false;
    const reconcile = async () => {
      if (running) return;
      running = true;
      try {
        const current = await primaryPeers();
        if (cancelled || !current.enabled) return;
        const plan = planPeerEnvironmentLinks({
          primaryEnvironmentId: primaryId,
          catalogReady: catalog.isReady,
          candidates: catalog.candidates,
          links: current.links,
          now: Date.now(),
        });
        for (const environmentId of plan.remove) {
          if (cancelled) return;
          try {
            await removePrimaryPeer(environmentId);
          } catch {
            console.debug("Peer environment link removal skipped", environmentId);
          }
          await revokePeerSessions(environmentId, peerLabel);
        }
        for (const candidate of plan.upsert) {
          if (cancelled) return;
          try {
            const link = await mintPeerSession(candidate, peerLabel);
            if (!link) continue;
            if (
              cancelled ||
              !appAtomRegistry.get(primaryServerSettingsAtom).exowattCrossEnvironmentAgentTools
            ) {
              await revokePeerSessions(candidate.environmentId, peerLabel);
              return;
            }
            try {
              await upsertPrimaryPeer(link);
            } catch (error) {
              // Don't orphan the session just minted on B.
              await revokePeerSessions(candidate.environmentId, peerLabel);
              throw error;
            }
          } catch {
            // Typed API errors may contain request details. Never log a pairing credential or bearer.
            console.debug("Peer environment link skipped", candidate.environmentId);
          }
        }
      } catch {
        console.debug("Peer environment link reconciliation skipped");
      } finally {
        running = false;
      }
    };
    void reconcile();
    const interval = setInterval(() => void reconcile(), CHECK_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [enabled, primaryId, primaryLabel, catalog]);
  return null;
}
