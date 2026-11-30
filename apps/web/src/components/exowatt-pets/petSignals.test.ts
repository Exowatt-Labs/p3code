import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import type { SidebarThreadStatus } from "../Sidebar.logic";
import {
  createP3PetBubbleQueue,
  dropP3PetBubblesFor,
  latestP3PetNeedsYou,
  rememberP3PetNeedsYou,
  reportP3PetThreads,
  setP3PetShown,
  resolveP3PetActivity,
  type P3PetBubble,
  type P3PetTransient,
} from "./petSignals";

const thread = (status: SidebarThreadStatus, quiet = false) => ({
  threadId: ThreadId.make(`t-${status}`),
  status,
  quiet,
});
const at = (activity: P3PetTransient["activity"], until = 2_000) => ({ activity, until });

describe("P3 pet activity across threads", () => {
  it("ranks needs you > error > working > success > idle", () => {
    const now = 1_000;
    expect(resolveP3PetActivity([], [], now)).toBe("idle");
    expect(resolveP3PetActivity([thread("ready")], [at("success")], now)).toBe("success");
    expect(resolveP3PetActivity([thread("working")], [at("success")], now)).toBe("working");
    expect(resolveP3PetActivity([thread("preparing")], [at("error")], now)).toBe("error");
    expect(resolveP3PetActivity([thread("working")], [at("error")], now)).toBe("error");
    for (const status of ["approval", "input", "request"] as const) {
      expect(resolveP3PetActivity([thread(status), thread("working")], [at("error")], now)).toBe(
        "waiting-for-user",
      );
    }
  });

  it("ignores expired events, quiet threads and statuses that need nothing", () => {
    expect(resolveP3PetActivity([], [at("error", 1_000)], 1_000)).toBe("idle");
    expect(resolveP3PetActivity([thread("input", true)], [], 0)).toBe("idle");
    for (const status of ["waiting", "failed", "limited", "ready"] as const) {
      expect(resolveP3PetActivity([thread(status)], [], 0)).toBe("idle");
    }
  });
});

describe("P3 pet bubble queue", () => {
  const bubble = (threadId: string, kind: P3PetBubble["kind"], environmentId = "local") => ({
    environmentId: EnvironmentId.make(environmentId),
    threadId: ThreadId.make(threadId),
    name: threadId,
    kind,
    open: () => {},
  });
  const names = (queue: ReturnType<typeof createP3PetBubbleQueue>) =>
    queue.snapshot().map((item) => `${item.name}:${item.kind}`);

  it("shows needs-you first, keeps one bubble per thread and notifies on change", () => {
    const queue = createP3PetBubbleQueue();
    const listener = vi.fn();
    queue.subscribe(listener);
    queue.push(bubble("tyr", "finished"));
    queue.push(bubble("diana", "needs-you"));
    queue.push(bubble("ares", "needs-you"));
    expect(names(queue)).toEqual(["diana:needs-you", "ares:needs-you", "tyr:finished"]);
    queue.push(bubble("diana", "finished"));
    expect(names(queue)).toEqual(["ares:needs-you", "tyr:finished", "diana:finished"]);
    // Same thread id in another environment is another thread.
    queue.push(bubble("tyr", "finished", "remote"));
    expect(names(queue)).toHaveLength(4);
    expect(listener).toHaveBeenCalledTimes(5);
  });

  it("dismisses, drops by thread, and never lets completions push out a needs-you", () => {
    const queue = createP3PetBubbleQueue(3);
    queue.push(bubble("diana", "needs-you"));
    for (const id of ["a", "b", "c", "d"]) queue.push(bubble(id, "finished"));
    expect(names(queue)).toEqual(["diana:needs-you", "c:finished", "d:finished"]);
    queue.push(bubble("x", "needs-you"));
    queue.push(bubble("y", "needs-you"));
    queue.push(bubble("z", "needs-you"));
    expect(names(queue)).toEqual(["x:needs-you", "y:needs-you", "z:needs-you"]);
    queue.dismiss(queue.snapshot()[0]!);
    queue.drop((item) => item.threadId === "z");
    expect(names(queue)).toEqual(["y:needs-you"]);
    const before = queue.snapshot();
    queue.drop(() => false);
    expect(queue.snapshot()).toBe(before);
  });
});

describe("P3 pet click target", () => {
  it("opens the newest thread still waiting on you, until it is answered or opened", () => {
    setP3PetShown(true);
    const local = EnvironmentId.make("local");
    const waiting = (threadId: string) => ({
      environmentId: local,
      threadId: ThreadId.make(threadId),
      name: threadId,
      kind: "needs-you" as const,
      open: () => {},
    });
    rememberP3PetNeedsYou(waiting("diana"));
    rememberP3PetNeedsYou(waiting("ares"));
    rememberP3PetNeedsYou({ ...waiting("tyr"), kind: "finished" });
    expect(latestP3PetNeedsYou()?.name).toBe("ares");
    dropP3PetBubblesFor(local, ThreadId.make("ares"));
    expect(latestP3PetNeedsYou()?.name).toBe("diana");
    reportP3PetThreads(local, [
      { threadId: ThreadId.make("diana"), status: "ready", quiet: false },
    ]);
    expect(latestP3PetNeedsYou()).toBeUndefined();
    rememberP3PetNeedsYou(waiting("diana"));
    setP3PetShown(false);
    expect(latestP3PetNeedsYou()).toBeUndefined();
  });
});
