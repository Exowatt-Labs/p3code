/**
 * Write actions for the thread Hub's artifact index, routed through the
 * `thread.artifact.pin|unpin|add|remove` orchestration commands the same way
 * pull-request link/unlink is (`useAtomCommand(threadEnvironment.<command>)`).
 * `available` is false when the environment predates artifacts, so the Hub
 * hides its write controls instead of offering ones that would fail.
 */
import type {
  ArtifactRef,
  ScopedThreadRef,
  ThreadArtifact,
  ThreadArtifactKind,
} from "@t3tools/contracts";
import { useMemo } from "react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useServerConfigs } from "~/state/entities";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";

export interface ThreadArtifactAddInput {
  readonly kind: ThreadArtifactKind;
  readonly label: string;
  readonly path?: string;
  readonly url?: string;
}

export interface ThreadArtifactActions {
  /** False while the environment does not advertise artifact commands; the UI hides its write controls. */
  readonly available: boolean;
  readonly pin: (artifact: ThreadArtifact) => Promise<void>;
  readonly unpin: (artifact: ThreadArtifact) => Promise<void>;
  readonly setPinned: (artifact: ThreadArtifact, pinned: boolean) => Promise<void>;
  readonly add: (input: ThreadArtifactAddInput) => Promise<void>;
  readonly remove: (artifact: ThreadArtifact) => Promise<void>;
}

type CommandResult = { readonly _tag: "Success" } | { readonly _tag: "Failure" };

function unwrap(result: CommandResult, interrupted: string): void {
  if (result._tag !== "Failure") return;
  if (isAtomCommandInterrupted(result as never)) throw new Error(interrupted);
  throw squashAtomCommandFailure(result as never);
}

/** Stable key for a user-added artifact: URL for links, path for files. */
function userArtifactRef(input: ThreadArtifactAddInput): ArtifactRef {
  const key = input.url ?? input.path ?? input.label;
  return {
    kind: input.kind,
    key,
    label: input.label,
    ...(input.path ? { path: input.path } : {}),
    ...(input.url ? { url: input.url } : {}),
  };
}

export function useThreadArtifactActions(
  threadRef: ScopedThreadRef | null | undefined,
): ThreadArtifactActions {
  const configs = useServerConfigs();
  const supported =
    threadRef == null
      ? false
      : configs.get(threadRef.environmentId)?.environment.capabilities?.threadArtifacts === true;
  const pin = useAtomCommand(threadEnvironment.pinArtifact, { reportFailure: true });
  const unpin = useAtomCommand(threadEnvironment.unpinArtifact, { reportFailure: true });
  const add = useAtomCommand(threadEnvironment.addArtifact, { reportFailure: true });
  const remove = useAtomCommand(threadEnvironment.removeArtifact, { reportFailure: true });
  return useMemo<ThreadArtifactActions>(() => {
    const available = supported && threadRef != null;
    const requireRef = (): ScopedThreadRef => {
      if (threadRef == null) throw new Error("No thread selected.");
      return threadRef;
    };
    const pinArtifact = async (artifact: ThreadArtifact) => {
      const ref = requireRef();
      unwrap(
        await pin({
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId, kind: artifact.kind, key: artifact.key },
        }),
        "Pin interrupted.",
      );
    };
    const unpinArtifact = async (artifact: ThreadArtifact) => {
      const ref = requireRef();
      unwrap(
        await unpin({
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId, kind: artifact.kind, key: artifact.key },
        }),
        "Unpin interrupted.",
      );
    };
    return {
      available,
      pin: pinArtifact,
      unpin: unpinArtifact,
      setPinned: (artifact, pinned) => (pinned ? pinArtifact(artifact) : unpinArtifact(artifact)),
      add: async (input) => {
        const ref = requireRef();
        unwrap(
          await add({
            environmentId: ref.environmentId,
            input: { threadId: ref.threadId, artifact: userArtifactRef(input) },
          }),
          "Add interrupted.",
        );
      },
      remove: async (artifact) => {
        const ref = requireRef();
        unwrap(
          await remove({
            environmentId: ref.environmentId,
            input: { threadId: ref.threadId, kind: artifact.kind, key: artifact.key },
          }),
          "Remove interrupted.",
        );
      },
    };
  }, [add, pin, remove, supported, threadRef, unpin]);
}
