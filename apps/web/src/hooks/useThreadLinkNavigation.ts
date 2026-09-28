import { useNavigate, useParams } from "@tanstack/react-router";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useEffect } from "react";

import { readThreadShells, useActiveEnvironmentId } from "../state/entities";
import { resolveThreadLink } from "../threadLinks";

export interface ThreadLinkNavigationEventTarget {
  addEventListener(type: "click", listener: (event: MouseEvent) => void, options?: boolean): void;
  removeEventListener(
    type: "click",
    listener: (event: MouseEvent) => void,
    options?: boolean,
  ): void;
}

function anchorFromEventTarget(
  target: EventTarget | null,
): Pick<HTMLAnchorElement, "getAttribute"> | null {
  if (target === null || typeof (target as { closest?: unknown }).closest !== "function")
    return null;
  return (
    target as unknown as {
      closest: (selector: string) => Pick<HTMLAnchorElement, "getAttribute"> | null;
    }
  ).closest("a[href]");
}

export function installThreadLinkNavigation(input: {
  readonly eventTarget: ThreadLinkNavigationEventTarget;
  readonly getApplicationHref: () => string;
  readonly currentEnvironmentId: EnvironmentId | null;
  readonly navigate: (target: { environmentId: EnvironmentId; threadId: ThreadId }) => void;
  readonly getKnownThreads: typeof readThreadShells;
}): () => void {
  const onClick = (event: MouseEvent) => {
    const anchor = anchorFromEventTarget(event.target);
    const href = anchor?.getAttribute("href");
    if (!href) return;
    const target = resolveThreadLink({
      href,
      currentEnvironmentId: input.currentEnvironmentId,
      knownThreads: input.getKnownThreads().map((thread) => ({
        environmentId: thread.environmentId,
        threadId: thread.id,
      })),
      applicationHref: input.getApplicationHref(),
    });
    if (target === null) return;
    event.preventDefault();
    event.stopPropagation();
    input.navigate({ environmentId: target.environmentId, threadId: target.threadId });
  };

  input.eventTarget.addEventListener("click", onClick, true);
  return () => input.eventTarget.removeEventListener("click", onClick, true);
}

export function resolveCurrentThreadEnvironmentId(
  routeParams: Partial<Record<"environmentId" | "threadId", string | undefined>>,
  activeEnvironmentId: EnvironmentId | null,
): EnvironmentId | null {
  return routeParams.environmentId && routeParams.threadId
    ? (routeParams.environmentId as EnvironmentId)
    : activeEnvironmentId;
}

export function useThreadLinkNavigation(): void {
  const navigate = useNavigate();
  const activeEnvironmentId = useActiveEnvironmentId();
  const routeParams = useParams({
    strict: false,
    select: (params) => ({
      environmentId: typeof params.environmentId === "string" ? params.environmentId : undefined,
      threadId: typeof params.threadId === "string" ? params.threadId : undefined,
    }),
  });
  const currentEnvironmentId = resolveCurrentThreadEnvironmentId(routeParams, activeEnvironmentId);

  useEffect(() => {
    if (typeof document === "undefined") return;
    return installThreadLinkNavigation({
      eventTarget: document,
      getApplicationHref: () => window.location.href,
      currentEnvironmentId,
      getKnownThreads: readThreadShells,
      navigate: ({ environmentId, threadId }) => {
        void navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId },
        });
      },
    });
  }, [currentEnvironmentId, navigate]);
}
