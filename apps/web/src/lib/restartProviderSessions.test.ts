import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  restartProviderSessions,
  type RestartableProviderSessionThread,
} from "./restartProviderSessions";

const environmentId = EnvironmentId.make("local");
const phi = ProviderInstanceId.make("phi");
const codex = ProviderInstanceId.make("codex");

function thread(
  id: string,
  status: string,
  instanceId = phi,
  activeTurnId: string | null = null,
): RestartableProviderSessionThread {
  return {
    environmentId,
    id: ThreadId.make(id),
    modelSelection: { instanceId },
    session: { status, activeTurnId, providerInstanceId: instanceId },
  };
}

describe("restartProviderSessions", () => {
  it("fans out to every non-running live phi session, including idle sessions", async () => {
    const stopped: string[] = [];
    const result = await restartProviderSessions({
      threads: [
        thread("ready", "ready"),
        thread("idle", "idle"),
        thread("error", "error"),
        thread("running", "running", phi, "turn-1"),
        thread("awaiting-approval", "running", phi, null),
        thread("starting", "starting"),
        thread("stopped", "stopped"),
        thread("codex", "idle", codex),
      ],
      driver: ProviderDriverKind.make("phi"),
      resolveDriver: (_environmentId, instanceId) =>
        instanceId === phi ? ProviderDriverKind.make("phi") : ProviderDriverKind.make("codex"),
      stop: async (candidate) => {
        stopped.push(candidate.id);
      },
    });

    expect(stopped).toEqual(["ready", "idle", "error"]);
    expect(result).toEqual({ restarted: 3, failed: 0, skippedRunning: 3 });
  });

  it("continues after individual failures and reports them", async () => {
    const stop = vi.fn(async (candidate: RestartableProviderSessionThread) => {
      if (candidate.id === "broken") throw new Error("nope");
    });
    const result = await restartProviderSessions({
      threads: [thread("healthy", "idle"), thread("broken", "ready")],
      driver: ProviderDriverKind.make("phi"),
      resolveDriver: () => ProviderDriverKind.make("phi"),
      stop,
    });

    expect(stop).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ restarted: 1, failed: 1, skippedRunning: 0 });
  });
});
