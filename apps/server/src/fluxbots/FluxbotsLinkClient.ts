// @effect-diagnostics globalTimers:off extendsNativeError:off -- plain TypeScript; FluxbotsLink maps it at the Effect boundary.
/**
 * The `p3` local-link loop, after Copper's `AgentLink` (Sources/Search/Fork/MCP/Link.swift).
 * Reconnects with a 1-30 s backoff; stops for good on revoke, takeover or a refused token.
 * @module FluxbotsLinkClient
 */
import { EXOWATT_FLUXBOTS_LINK_NAME, type ExowattFluxbotsGrant } from "@t3tools/contracts";

import { describeFluxbotsFailure, type FluxbotsApi, FluxbotsApiError } from "./FluxbotsApi.ts";
import { redactFluxbotsSecrets } from "./FluxbotsConfig.ts";
import {
  callP3LinkTool,
  type LinkCaller,
  type LinkThreadHost,
  p3LinkToolsFor,
  toolError,
} from "./FluxbotsLinkTools.ts";

export type LinkClientState =
  | "connecting"
  | "connected"
  | "offline"
  | "token_rejected"
  | "superseded"
  | "revoked";

export interface LinkClientStatus {
  readonly state: LinkClientState;
  readonly linkId: string | null;
  readonly ownerUserId: string | null;
  readonly lastError: string | null;
  readonly grants: ReadonlyArray<ExowattFluxbotsGrant>;
}

export interface LinkClientOptions {
  readonly api: FluxbotsApi;
  readonly host: LinkThreadHost;
  readonly label: string;
  readonly device: string;
  readonly clientVersion: string;
  /** The link id remembered from an earlier run; `null` registers one. */
  readonly linkId: string | null;
  /** Register even with a known id (the owner switched it on, or a new token): un-revokes. */
  readonly fresh: boolean;
  readonly onStatus: (status: LinkClientStatus) => void;
  /** Persists a newly registered id; the registration counts only once this resolves. */
  readonly onLinkId?: (linkId: string) => Promise<void>;
  /** Injected for tests; resolves after `ms`, or rejects/resolves early when `signal` aborts. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Injected for tests; epoch milliseconds. */
  readonly now?: () => number;
}

export interface LinkClientHandle {
  readonly stop: () => void;
  /** Settles when the loop has ended (stopped, revoked, superseded or token rejected). */
  readonly done: Promise<void>;
}

export const LINK_HEARTBEAT_MS = 15_000;
/** The service pings every 15 s; three missed is a dead stream. Opening one gets as long. */
export const LINK_STREAM_IDLE_MS = 45_000;
const REPLY_TIMEOUT_MS = 60_000;
/** Answers kept for the service's replays, so a call whose reply was lost never runs twice. */
const REPLIES_KEPT = 200;
const REPLY_KEPT_MS = 15 * 60_000;
const MAX_IN_FLIGHT_CALLS = 4;
/** A stream that drops sooner keeps climbing the backoff, so a flapping service is not hammered. */
const LINK_STABLE_STREAM_MS = 30_000;

/** Copper's `LinkWire.backoff`: 1, 2, 4, 8, 16, 30 s. */
const linkBackoffMs = (attempt: number) =>
  Math.min(30, 2 ** Math.max(0, Math.min(attempt, 5))) * 1_000;

const realSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });

class LinkEnded extends Error {
  readonly reason: "superseded" | "revoked";
  constructor(reason: "superseded" | "revoked") {
    super(reason);
    this.reason = reason;
  }
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);

/** A `LinkGrant[]` from the wire, loosely; the bot's name rides along when the service sends it. */
export function readLinkGrants(value: unknown): Array<ExowattFluxbotsGrant> {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).flatMap((grant) => {
    const botId = str(grant["botId"]);
    if (botId === null) return [];
    const bot = isRecord(grant["bot"]) ? grant["bot"] : {};
    return [
      {
        botId,
        enabled: grant["enabled"] !== false,
        handle: str(bot["handle"]),
        name: str(bot["name"]),
      },
    ];
  });
}

function readCaller(value: unknown): LinkCaller | null {
  if (!isRecord(value)) return null;
  const botId = str(value["botId"]);
  if (botId === null) return null;
  return {
    botId,
    botHandle: str(value["botHandle"]) ?? "",
    botName: str(value["botName"]) ?? "",
    sessionId: str(value["sessionId"]),
    runId: str(value["runId"]),
  };
}

const describe = (error: unknown) =>
  error instanceof FluxbotsApiError
    ? describeFluxbotsFailure(error.failure)
    : redactFluxbotsSecrets(error instanceof Error ? error.message : String(error));

/** The status a loop-ending error leaves, or `null` for one worth retrying. */
function terminalStatus(error: unknown): Partial<LinkClientStatus> | null {
  if (error instanceof LinkEnded) {
    return error.reason === "revoked"
      ? {
          state: "revoked",
          grants: [],
          lastError: "The link was revoked; switch it off and on to link again.",
        }
      : {
          state: "superseded",
          lastError: "Another P3 server took the p3 link; switch it off and on to take it back.",
        };
  }
  if (error instanceof FluxbotsApiError && error.failure.kind === "unauthorized") {
    return { state: "token_rejected", lastError: describe(error) };
  }
  if (error instanceof FluxbotsApiError && error.failure.kind === "gone") {
    return { state: "revoked", grants: [], lastError: describe(error) };
  }
  return null;
}

export function startLinkClient(options: LinkClientOptions): LinkClientHandle {
  const sleep = options.sleep ?? realSleep;
  const now = options.now ?? Date.now;
  const stopped = new AbortController();
  // Aborted when the loop ends for good, from wherever the refusal came; in-flight calls stop too.
  const ending = new AbortController();
  const halted = AbortSignal.any([stopped.signal, ending.signal]);
  let endedBy: unknown;
  const serving = new Map<string, AbortController>();
  const replies = new Map<string, { readonly reply: Json; readonly at: number }>();
  halted.addEventListener(
    "abort",
    () => {
      for (const controller of serving.values()) controller.abort();
    },
    { once: true },
  );
  const endWith = (error: unknown) => {
    if (endedBy === undefined) endedBy = error;
    ending.abort();
  };
  const throwIfEnded = () => {
    if (endedBy !== undefined) throw endedBy;
  };
  /** A refused token or a gone link ends the loop; any other failure is only reported. */
  const postFailed = (what: string | null) => (error: unknown) => {
    if (halted.aborted) return;
    if (terminalStatus(error) !== null) return endWith(error);
    if (what !== null) set({ lastError: `${what}: ${describe(error)}` });
  };
  let status: LinkClientStatus = {
    state: "connecting",
    linkId: options.linkId,
    ownerUserId: null,
    lastError: null,
    grants: [],
  };
  const set = (patch: Partial<LinkClientStatus>) => {
    if (stopped.signal.aborted) return;
    status = { ...status, ...patch };
    options.onStatus(status);
  };
  const linkPath = (...rest: Array<string>) => ["v1", "me", "links", status.linkId ?? "", ...rest];

  const post = (frames: ReadonlyArray<Json>, timeoutMs = REPLY_TIMEOUT_MS) =>
    options.api.request("POST", linkPath("frames"), {
      body: { frames },
      linkRoute: true,
      timeoutMs,
      signal: halted,
    });

  const adoptLink = async (link: unknown) => {
    if (!isRecord(link)) return;
    const id = str(link["id"]);
    const ownerUserId = str(link["ownerUserId"]);
    if (id !== null && id !== status.linkId) {
      // Unsaved, a restart would re-register and undo a revoke made while P3 was down.
      if (options.onLinkId !== undefined) {
        try {
          await options.onLinkId(id);
        } catch (error) {
          throw new Error(`Couldn't save the link id: ${describe(error)}`, { cause: error });
        }
      }
      set({ linkId: id });
    }
    if (ownerUserId !== null) set({ ownerUserId });
    if (link["state"] === "revoked" || str(link["revokedAt"]) !== null) {
      throw new LinkEnded("revoked");
    }
  };

  const createLink = async () => {
    await adoptLink(
      await options.api.request("POST", ["v1", "me", "links"], {
        body: {
          name: EXOWATT_FLUXBOTS_LINK_NAME,
          label: options.label.slice(0, 120),
          kind: "mcp",
          device: options.device.slice(0, 120),
          clientVersion: options.clientVersion.slice(0, 40),
        },
        signal: halted,
      }),
    );
  };

  /** A revoke made while P3 was down must hold: only the owner's say-so re-registers. */
  const checkLink = async () => {
    try {
      await adoptLink(
        await options.api.request("GET", linkPath(), { linkRoute: true, signal: halted }),
      );
    } catch (error) {
      if (error instanceof FluxbotsApiError && error.failure.kind === "gone") {
        throw new LinkEnded("revoked");
      }
      throw error;
    }
  };

  const serve = async (frame: Json) => {
    const requestId = str(frame["id"]);
    const caller = readCaller(frame["caller"]);
    if (requestId === null || caller === null || halted.aborted) return;
    // A reconnect replays what the service still holds as pending: answer again, never re-run.
    const kept = replies.get(requestId);
    if (kept !== undefined) {
      await post([kept.reply]).catch(postFailed("Couldn't send a reply"));
      return;
    }
    if (serving.has(requestId)) return;
    if (frame["method"] === "tools/call" && serving.size >= MAX_IN_FLIGHT_CALLS) {
      const busy = toolError(
        `P3 is already handling ${MAX_IN_FLIGHT_CALLS} requests from this link; try again when one finishes.`,
      );
      await post([{ type: "reply", requestId, result: busy }]).catch(postFailed(null));
      return;
    }
    const controller = new AbortController();
    serving.set(requestId, controller);
    let reply: Json;
    try {
      const method = frame["method"];
      if (method === "tools/list") {
        // Per caller: a bot sees only the tools its access level in P3 Settings allows.
        const tools = await options.host
          .accessFor(caller.botId)
          .then(p3LinkToolsFor)
          .catch(() => p3LinkToolsFor("start"));
        reply = { type: "reply", requestId, result: { tools } };
      } else if (method === "tools/call") {
        const params = isRecord(frame["params"]) ? frame["params"] : {};
        const request = { linkId: status.linkId ?? "", requestId, signal: controller.signal };
        const result = await callP3LinkTool(options.host, params, caller, request).catch(
          (error: unknown) => toolError(`P3 could not do that: ${describe(error)}`),
        );
        reply = { type: "reply", requestId, result };
      } else {
        reply = {
          type: "reply",
          requestId,
          error: { code: -32601, message: `Method not found: ${String(method)}` },
        };
      }
    } finally {
      serving.delete(requestId);
    }
    if (halted.aborted) return;
    keepReply(requestId, reply);
    await post([reply]).catch(postFailed("Couldn't send a reply"));
  };

  const keepReply = (requestId: string, reply: Json) => {
    const at = now();
    for (const [id, kept] of replies) {
      if (replies.size < REPLIES_KEPT && at - kept.at < REPLY_KEPT_MS) break;
      replies.delete(id);
    }
    replies.set(requestId, { reply, at });
  };

  const handleFrame = async (frame: Json) => {
    switch (frame["type"]) {
      case "hello":
        await adoptLink(frame["link"]);
        set({ grants: readLinkGrants(frame["grants"]), state: "connected", lastError: null });
        return;
      case "request":
        void serve(frame);
        return;
      case "grants":
        set({ grants: readLinkGrants(frame["items"]) });
        return;
      case "cancel": {
        const requestId = str(frame["requestId"]);
        if (requestId !== null) serving.get(requestId)?.abort();
        return;
      }
      case "superseded":
        throw new LinkEnded("superseded");
      case "revoked":
        throw new LinkEnded("revoked");
      default:
        return;
    }
  };

  /** One mailbox stream, until it ends. True when it stayed up long enough to reset the backoff. */
  const stream = async (): Promise<boolean> => {
    const streamAbort = new AbortController();
    const onHalt = () => streamAbort.abort();
    halted.addEventListener("abort", onHalt, { once: true });
    let idle: ReturnType<typeof setTimeout> | undefined;
    const armIdle = () => {
      clearTimeout(idle);
      idle = setTimeout(() => streamAbort.abort(), LINK_STREAM_IDLE_MS);
    };
    let online = false;
    let openedAt = 0;
    const stable = () => online && now() - openedAt >= LINK_STABLE_STREAM_MS;
    // A response header that never comes is a dead stream too.
    const opened = new AbortController();
    void sleep(LINK_STREAM_IDLE_MS, AbortSignal.any([opened.signal, streamAbort.signal])).then(
      () => {
        if (!opened.signal.aborted) streamAbort.abort();
      },
    );
    try {
      const events = await options.api.stream(linkPath("frames"), {
        query: { device: options.device, clientVersion: options.clientVersion },
        signal: streamAbort.signal,
      });
      opened.abort();
      online = true;
      openedAt = now();
      set({ state: "connected", lastError: null });
      armIdle();
      void (async () => {
        while (!streamAbort.signal.aborted) {
          await sleep(LINK_HEARTBEAT_MS, streamAbort.signal);
          if (streamAbort.signal.aborted) return;
          await post([{ type: "heartbeat" }], 10_000).catch(postFailed(null));
        }
      })();
      for await (const event of events) {
        armIdle();
        let frame: unknown;
        try {
          frame = JSON.parse(event.data);
        } catch {
          continue;
        }
        if (isRecord(frame)) await handleFrame(frame);
      }
      return stable();
    } catch (error) {
      if (error instanceof LinkEnded || error instanceof FluxbotsApiError) throw error;
      // An aborted read (stop, or the idle watchdog) ends this stream; the loop decides.
      if (online && streamAbort.signal.aborted) return stable();
      throw error;
    } finally {
      opened.abort();
      clearTimeout(idle);
      streamAbort.abort();
      halted.removeEventListener("abort", onHalt);
    }
  };

  const loop = async () => {
    let attempt = 0;
    let fresh = options.fresh || options.linkId === null;
    while (!stopped.signal.aborted) {
      try {
        throwIfEnded();
        if (fresh || status.linkId === null) {
          await createLink();
          fresh = false;
        } else {
          await checkLink();
        }
        if (stopped.signal.aborted) return;
        if (await stream()) attempt = 0;
        throwIfEnded();
        if (stopped.signal.aborted) return;
        set({ state: "offline", lastError: "Disconnected, reconnecting" });
      } catch (caught) {
        if (stopped.signal.aborted) return;
        const error = endedBy ?? caught;
        const ended = terminalStatus(error);
        if (ended !== null) {
          endWith(error);
          set(ended);
          return;
        }
        set({ state: "offline", lastError: `${describe(error)}, retrying` });
      }
      const wait = linkBackoffMs(attempt);
      attempt += 1;
      await sleep(wait, halted);
      if (!halted.aborted) set({ state: "connecting" });
    }
  };

  const done = loop().finally(() => ending.abort());
  return { stop: () => stopped.abort(), done };
}
