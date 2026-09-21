/**
 * Write actions for the thread Hub's artifact index.
 *
 * The backend orchestration commands (`thread.artifact.pin|unpin|add|remove`)
 * are landing separately, so this file is the one place the UI talks to them.
 * Every stub below is marked TODO(hub-artifact-commands) and follows the shape
 * pull-request link/unlink uses (`useAtomCommand(threadEnvironment.<command>)`,
 * failures reported by the command layer). Wiring them means:
 *
 *   1. flipping `THREAD_ARTIFACT_COMMANDS_AVAILABLE` to `true`,
 *   2. replacing each stub body with the matching `useAtomCommand` call.
 *
 * Until then `available` is false and the Hub hides its pin / add / remove
 * affordances rather than offering controls that silently do nothing.
 */
import type { ScopedThreadRef, ThreadArtifact, ThreadArtifactKind } from "@t3tools/contracts";
import { useMemo } from "react";

/** Flip to `true` in the same change that replaces the stubs below. */
const THREAD_ARTIFACT_COMMANDS_AVAILABLE = false;

export interface ThreadArtifactAddInput {
  readonly kind: ThreadArtifactKind;
  readonly label: string;
  readonly path?: string;
  readonly url?: string;
}

export interface ThreadArtifactActions {
  /** False while the server commands are unavailable; the UI hides its write controls. */
  readonly available: boolean;
  readonly pin: (artifact: ThreadArtifact) => Promise<void>;
  readonly unpin: (artifact: ThreadArtifact) => Promise<void>;
  readonly setPinned: (artifact: ThreadArtifact, pinned: boolean) => Promise<void>;
  readonly add: (input: ThreadArtifactAddInput) => Promise<void>;
  readonly remove: (artifact: ThreadArtifact) => Promise<void>;
}

const unavailable = (command: string) => async () => {
  // Reaching here means a control was rendered while `available` was false.
  console.warn(`[hub] ${command} is not wired up yet`);
};

export function useThreadArtifactActions(
  threadRef: ScopedThreadRef | null | undefined,
): ThreadArtifactActions {
  // TODO(hub-artifact-commands): replace with, mirroring usePullRequestLinking:
  //   const pin = useAtomCommand(threadEnvironment.pinThreadArtifact, { reportFailure: true });
  //   const unpin = useAtomCommand(threadEnvironment.unpinThreadArtifact, { reportFailure: true });
  //   const add = useAtomCommand(threadEnvironment.addThreadArtifact, { reportFailure: true });
  //   const remove = useAtomCommand(threadEnvironment.removeThreadArtifact, { reportFailure: true });
  return useMemo<ThreadArtifactActions>(() => {
    const available = THREAD_ARTIFACT_COMMANDS_AVAILABLE && threadRef != null;
    // TODO(hub-artifact-commands): `thread.artifact.pin` — { threadId, key }.
    const pin = unavailable("thread.artifact.pin");
    // TODO(hub-artifact-commands): `thread.artifact.unpin` — { threadId, key }.
    const unpin = unavailable("thread.artifact.unpin");
    // TODO(hub-artifact-commands): `thread.artifact.add` — { threadId, kind, label, path?, url? }.
    const add = unavailable("thread.artifact.add");
    // TODO(hub-artifact-commands): `thread.artifact.remove` — { threadId, key }.
    const remove = unavailable("thread.artifact.remove");
    return {
      available,
      pin,
      unpin,
      setPinned: (_artifact, pinned) => (pinned ? pin() : unpin()),
      add,
      remove,
    };
  }, [threadRef]);
}
