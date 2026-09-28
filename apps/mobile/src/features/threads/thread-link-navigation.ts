import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { resolveThreadLink, type ThreadLinkCandidate } from "@t3tools/client-runtime/thread-links";

export function navigateToMobileThreadLink(input: {
  readonly href: string;
  readonly currentEnvironmentId: EnvironmentId;
  readonly knownThreads: readonly ThreadLinkCandidate[];
  readonly navigate: (target: { environmentId: EnvironmentId; threadId: ThreadId }) => void;
}): boolean {
  const target = resolveThreadLink({
    href: input.href,
    currentEnvironmentId: input.currentEnvironmentId,
    knownThreads: input.knownThreads,
  });
  if (target === null) return false;
  input.navigate({ environmentId: target.environmentId, threadId: target.threadId });
  return true;
}
