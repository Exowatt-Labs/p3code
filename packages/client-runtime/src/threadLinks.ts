import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import { parseThreadLinkHref, percentDecodedThreadLinkId } from "@t3tools/shared/threadLinks";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";

export interface ThreadLinkCandidate {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

// These app-owned routes also happen to have two path segments. They must be
// left to the router rather than delegated to thread navigation.
const NON_THREAD_APPLICATION_ROUTE_ROOTS = new Set([
  "agents",
  "changelog",
  "connect",
  "customize",
  "draft",
  "pair",
  "projects",
  "pull-requests",
  "settings",
  "usage",
  "welcome",
]);

export function isNonThreadApplicationRouteRoot(root: string): boolean {
  return NON_THREAD_APPLICATION_ROUTE_ROOTS.has(root.toLowerCase());
}

function routeSegments(pathname: string): readonly [string, string] | null {
  const segments = pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
  return segments.length === 2 ? (segments as [string, string]) : null;
}

function routePath(url: URL): string {
  // Hash history can retain a non-root pathname after an OAuth redirect. The
  // hash is the router's authoritative path whenever it carries a route.
  return url.hash.startsWith("#/") ? url.hash.slice(1) : url.pathname;
}

function hasSameApplicationAuthority(application: URL, navigation: URL): boolean {
  // Electron's t3code:// URLs have an opaque origin (`null`). Comparing origin
  // alone would reject links that are plainly inside the same desktop app.
  if (application.origin !== "null" && navigation.origin !== "null") {
    return application.origin === navigation.origin;
  }
  return (
    application.protocol === navigation.protocol &&
    application.hostname === navigation.hostname &&
    application.port === navigation.port
  );
}

function knownThread(
  candidate: ThreadLinkCandidate,
  knownThreads: readonly ThreadLinkCandidate[],
  allowWhenEmpty: boolean,
  allowUnknown: boolean,
): ThreadLinkCandidate | null {
  const match = knownThreads.find(
    (thread) =>
      thread.environmentId === candidate.environmentId && thread.threadId === candidate.threadId,
  );
  if (match) return match;
  if (knownThreads.length === 0) return allowWhenEmpty ? candidate : null;
  return allowUnknown ? candidate : null;
}

/** Resolve links owned by this app, without hijacking ordinary web links. */
export function resolveThreadLink(input: {
  readonly href: string;
  readonly currentEnvironmentId?: EnvironmentId | null;
  readonly knownThreads: readonly ThreadLinkCandidate[];
  /** Full current location, not just `location.origin` (which is null for desktop schemes). */
  readonly applicationHref?: string | undefined;
}): ScopedThreadRef | null {
  const isRelativeHref = !/^[a-z][a-z\d+.-]*:/iu.test(input.href);
  const isRouteRelativeHref =
    (input.href.startsWith("/") && !input.href.startsWith("//")) || input.href.startsWith("#/");
  if (isRelativeHref && input.href.startsWith("#") && !input.href.startsWith("#/")) return null;
  const baseHref = input.applicationHref ?? "http://p3.local/";
  let parsed: URL;
  let application: URL | null = null;
  try {
    parsed = new URL(input.href, baseHref);
    application = new URL(baseHref);
  } catch {
    return null;
  }

  let candidate: ThreadLinkCandidate | null = null;
  let allowWhenShellsEmpty = false;
  let allowUnknownShell = false;
  // Environment-less links name only a thread: prefer it in the current
  // environment, then wherever the shell knows it, then assume the current one.
  const environmentlessCandidate = (threadId: ThreadId): ThreadLinkCandidate | null => {
    const matches = input.knownThreads.filter((thread) => thread.threadId === threadId);
    const currentMatch = matches.find(
      (thread) => thread.environmentId === input.currentEnvironmentId,
    );
    return (
      currentMatch ??
      matches[0] ??
      (input.currentEnvironmentId ? { environmentId: input.currentEnvironmentId, threadId } : null)
    );
  };
  // Upstream's `t3-thread://v1/<id>` keeps the id as written; a percent-encoded
  // id is only decoded when the written form names no known thread.
  const upstreamThreadId = parseThreadLinkHref(input.href);
  if (upstreamThreadId !== null) {
    const decoded = percentDecodedThreadLinkId(upstreamThreadId);
    const threadId =
      decoded !== null &&
      !input.knownThreads.some((thread) => thread.threadId === upstreamThreadId) &&
      input.knownThreads.some((thread) => thread.threadId === decoded)
        ? decoded
        : upstreamThreadId;
    candidate = environmentlessCandidate(threadId);
    allowWhenShellsEmpty = true;
    allowUnknownShell = true;
  } else if (parsed.protocol === "p3:" && parsed.hostname === "thread") {
    const threadSegments = parsed.pathname.split("/").filter(Boolean);
    if (threadSegments.length !== 1) return null;
    let threadId: ThreadId;
    try {
      threadId = decodeURIComponent(threadSegments[0]!) as ThreadId;
    } catch {
      return null;
    }
    candidate = environmentlessCandidate(threadId);
    allowWhenShellsEmpty = true;
    allowUnknownShell = true;
  } else if (parsed.protocol === "http:" || parsed.protocol === "https:" || isRouteRelativeHref) {
    const segments = routeSegments(routePath(parsed));
    if (segments === null) return null;
    const explicitCandidate = {
      environmentId: segments[0] as EnvironmentId,
      threadId: segments[1] as ThreadId,
    };
    const isLoopback = isLocalLoopbackHost(parsed.hostname);
    const isOwnRoute = application !== null && hasSameApplicationAuthority(application, parsed);
    if (isOwnRoute && isNonThreadApplicationRouteRoot(segments[0]!)) {
      return null;
    }
    // A loopback URL is only enough evidence when the shell already knows the
    // target. Otherwise a pasted localhost link could belong to another app.
    if (isOwnRoute) {
      candidate = explicitCandidate;
      allowWhenShellsEmpty = true;
    } else if (isLoopback) {
      candidate = explicitCandidate;
      allowWhenShellsEmpty = false;
    } else if (isRouteRelativeHref && input.applicationHref === undefined) {
      candidate = explicitCandidate;
      allowWhenShellsEmpty = true;
    }
  } else if (application !== null && hasSameApplicationAuthority(application, parsed)) {
    const segments = routeSegments(routePath(parsed));
    if (segments !== null && !isNonThreadApplicationRouteRoot(segments[0]!)) {
      candidate = {
        environmentId: segments[0] as EnvironmentId,
        threadId: segments[1] as ThreadId,
      };
      allowWhenShellsEmpty = true;
    }
  }

  if (candidate === null) return null;
  const resolved = knownThread(
    candidate,
    input.knownThreads,
    allowWhenShellsEmpty,
    allowUnknownShell,
  );
  return resolved ? scopeThreadRef(resolved.environmentId, resolved.threadId) : null;
}
