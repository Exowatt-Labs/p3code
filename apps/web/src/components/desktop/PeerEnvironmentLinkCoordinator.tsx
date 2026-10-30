import { useAtomValue } from "@effect/atom-react";
import { bootstrapRemoteBearerSession } from "@t3tools/client-runtime/authorization";
import { executeAuthenticatedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environment-http-auth";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { useEffect } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { PrimaryEnvironmentHttpClient } from "../../environments/primary/httpClient";
import { runPrimaryHttp, runtime } from "../../lib/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentPresentations } from "../../state/presentation";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { primaryServerSettingsAtom } from "../../state/server";
import { environmentSession, readPreparedConnection } from "../../state/session";
import { planPeerEnvironmentLinks, type PeerLinkCandidate } from "./peerEnvironmentLinks";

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
      connected:
        get(environmentPresentations.presentationAtom(environmentId))?.connection.phase ===
        "connected",
      httpBaseUrl: prepared?.httpBaseUrl ?? null,
      bearer: prepared?.httpAuthorization?._tag === "Bearer",
      remote:
        entry.target._tag !== "PrimaryConnectionTarget" &&
        (prepared?.target._tag === "SshConnectionTarget" ||
          prepared?.target._tag === "BearerConnectionTarget"),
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

async function mintPeerSession(candidate: PeerLinkCandidate, primaryLabel: string) {
  const prepared = readPreparedConnection(candidate.environmentId);
  if (
    !prepared ||
    prepared.httpAuthorization?._tag !== "Bearer" ||
    prepared.httpBaseUrl !== candidate.httpBaseUrl
  )
    return null;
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
          payload: { label: `p3-peer:${primaryLabel}`, scopes: [...PEER_SCOPES] },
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

  // oxlint-disable-next-line t3code/react-effect-budget -- Sync the primary's peer links with live desktop connections and periodic expiry.
  useEffect(() => {
    if (!enabled || !primaryId || !catalog.isReady) return;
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
        }
        const primaryLabel =
          catalog.candidates.find((candidate) => candidate.environmentId === primaryId)?.label ??
          "P3 Code";
        for (const candidate of plan.upsert) {
          if (cancelled) return;
          try {
            const link = await mintPeerSession(candidate, primaryLabel);
            if (!link) continue;
            if (
              cancelled ||
              !appAtomRegistry.get(primaryServerSettingsAtom).exowattCrossEnvironmentAgentTools
            )
              return;
            await upsertPrimaryPeer(link);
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
  }, [enabled, primaryId, catalog]);
  return null;
}
