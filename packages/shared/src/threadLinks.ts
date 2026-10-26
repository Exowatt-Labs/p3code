import { ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const THREAD_LINK_PROTOCOL = "t3-thread";
const THREAD_LINK_HREF_PREFIX = `${THREAD_LINK_PROTOCOL}://v1/`;
// Code comes first in the alternation so a link written inside a code span or fence is skipped.
const THREAD_LINK_OUTSIDE_CODE =
  /(?<fence>(`{3,}|~{3,})[\s\S]*?(?:\2|$))|(?<span>(`+)[^\n]*?\4)|\[[^\]\n]*\]\((?<href>t3-thread:\/\/v1\/[^\s)]+)\)/g;

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

/** The id as written. Thread ids can hold percent escapes of their own, so it is not decoded. */
export function parseThreadLinkHref(href: string): ThreadId | null {
  if (!href.startsWith(THREAD_LINK_HREF_PREFIX)) return null;
  return Option.getOrNull(decodeThreadId(href.slice(THREAD_LINK_HREF_PREFIX.length)));
}

export function percentDecodedThreadLinkId(threadId: ThreadId): ThreadId | null {
  try {
    const decoded = decodeURIComponent(threadId);
    return decoded === threadId ? null : Option.getOrNull(decodeThreadId(decoded));
  } catch {
    return null;
  }
}

export function resolveThreadLinkRef(
  source: ScopedThreadRef,
  refs: ReadonlyArray<ScopedThreadRef>,
): ScopedThreadRef | null {
  const decodedId = percentDecodedThreadLinkId(source.threadId);
  const ids = decodedId === null ? [source.threadId] : [source.threadId, decodedId];
  for (const threadId of ids) {
    const local = refs.find(
      (ref) => ref.environmentId === source.environmentId && ref.threadId === threadId,
    );
    if (local) return local;
  }
  for (const threadId of ids) {
    let match: ScopedThreadRef | null = null;
    for (const ref of refs) {
      if (ref.threadId !== threadId) continue;
      if (match !== null) return null;
      match = ref;
    }
    if (match !== null) return match;
  }
  return null;
}

/**
 * exowatt: P3 agents write thread links as `p3://thread/<percent-encoded id>`
 * (see `threadReferenceMarkdown`); that stays the canonical form agents emit.
 * The client renders both it and upstream's `t3-thread://v1/<id>`.
 */
export const P3_THREAD_LINK_PROTOCOL = "p3";
const P3_THREAD_LINK_HREF_PREFIX = `${P3_THREAD_LINK_PROTOCOL}://thread/`;

/** The id of a `p3://thread/<id>` link, percent-decoded (P3 encodes it as one path segment). */
export function parseP3ThreadLinkHref(href: string): ThreadId | null {
  if (!href.startsWith(P3_THREAD_LINK_HREF_PREFIX)) return null;
  const segment = href.slice(P3_THREAD_LINK_HREF_PREFIX.length);
  if (segment.length === 0 || segment.includes("/")) return null;
  try {
    return Option.getOrNull(decodeThreadId(decodeURIComponent(segment)));
  } catch {
    return null;
  }
}

/** exowatt: either thread-link form, so markdown keeps the href instead of stripping it. */
export function isThreadLinkHref(href: string): boolean {
  return parseThreadLinkHref(href) !== null || parseP3ThreadLinkHref(href) !== null;
}

/** exowatt: the id as one path segment; `encodeURIComponent` leaves `)` literal, which ends a link. */
export function formatP3ThreadLinkHref(threadId: string): string {
  const segment = encodeURIComponent(threadId).replace(
    /[!'()*]/gu,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${P3_THREAD_LINK_HREF_PREFIX}${segment}`;
}

/**
 * exowatt: links agents and the tool `link` field carry use P3's `p3://thread/<id>`
 * form, with brackets and backslashes in the label escaped rather than dropped.
 */
export function formatThreadLink(threadId: string, label: string): string {
  const cleaned = label.replace(/\s+/g, " ").trim() || threadId;
  const escaped = cleaned.replaceAll("\\", "\\\\").replaceAll("[", "\\[").replaceAll("]", "\\]");
  return `[${escaped}](${formatP3ThreadLinkHref(threadId)})`;
}

/** Upstream's `t3-thread://v1/<id>` form, kept so relabeling never rewrites an href. */
function formatUpstreamThreadLink(threadId: string, label: string): string {
  const cleaned = label
    .replace(/[[\]\\\r\n]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `[${cleaned || threadId}](${THREAD_LINK_HREF_PREFIX}${threadId})`;
}

export function hasThreadLinks(markdown: string): boolean {
  return markdown.includes(`](${THREAD_LINK_HREF_PREFIX}`);
}

export function relabelThreadLinks(
  markdown: string,
  title: (threadId: ThreadId) => string | undefined,
): string {
  if (!hasThreadLinks(markdown)) return markdown;
  return markdown.replace(THREAD_LINK_OUTSIDE_CODE, (source, ...args) => {
    const href = (args.at(-1) as { href?: string }).href;
    if (href === undefined) return source;
    const written = parseThreadLinkHref(href);
    if (written === null) return source;
    const decoded = percentDecodedThreadLinkId(written);
    const threadId =
      title(written) === undefined && decoded !== null && title(decoded) !== undefined
        ? decoded
        : written;
    const label = title(threadId)?.trim();
    return label ? formatUpstreamThreadLink(threadId, label) : source;
  });
}
