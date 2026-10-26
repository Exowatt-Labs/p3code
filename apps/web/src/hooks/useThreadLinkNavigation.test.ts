import { describe, expect, it, vi } from "vite-plus/test";

import {
  installThreadLinkNavigation,
  resolveCurrentThreadEnvironmentId,
} from "./useThreadLinkNavigation";

function makeEventTarget(href: string) {
  const listeners = new Set<(event: MouseEvent) => void>();
  const anchor = { getAttribute: (name: string) => (name === "href" ? href : null) };
  return {
    target: { closest: () => anchor },
    eventTarget: {
      addEventListener: (_type: "click", listener: (event: MouseEvent) => void) =>
        listeners.add(listener),
      removeEventListener: (_type: "click", listener: (event: MouseEvent) => void) =>
        listeners.delete(listener),
    },
    listeners,
  };
}

describe("resolveCurrentThreadEnvironmentId", () => {
  it("uses route params only for a thread route", () => {
    expect(
      resolveCurrentThreadEnvironmentId(
        { environmentId: "settings", threadId: undefined },
        "env-active" as never,
      ),
    ).toBe("env-active");
    expect(
      resolveCurrentThreadEnvironmentId(
        { environmentId: "env-route", threadId: "thread-1" },
        "env-active" as never,
      ),
    ).toBe("env-route");
  });
});

describe("installThreadLinkNavigation", () => {
  it("navigates a delegated thread link exactly once, including modified clicks", () => {
    const harness = makeEventTarget("p3://thread/thread-1");
    const navigate = vi.fn();
    const cleanup = installThreadLinkNavigation({
      eventTarget: harness.eventTarget,
      getApplicationHref: () => "http://app.local/env-a/current",
      getCurrentEnvironmentId: () => "env-a" as never,
      getKnownThreads: () => [{ environmentId: "env-a", id: "thread-1" }] as never,
      navigate,
    });
    const event = {
      target: harness.target,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      metaKey: true,
    } as unknown as MouseEvent;
    for (const listener of harness.listeners) listener(event);

    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith({ environmentId: "env-a", threadId: "thread-1" });
    cleanup();
  });

  it("removes the delegated listener during cleanup", () => {
    const harness = makeEventTarget("p3://thread/thread-1");
    const navigate = vi.fn();
    const cleanup = installThreadLinkNavigation({
      eventTarget: harness.eventTarget,
      getApplicationHref: () => "http://app.local/",
      getCurrentEnvironmentId: () => "env-a" as never,
      getKnownThreads: () => [{ environmentId: "env-a", id: "thread-1" }] as never,
      navigate,
    });
    cleanup();

    const event = {
      target: harness.target,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as MouseEvent;
    for (const listener of harness.listeners) listener(event);
    expect(navigate).not.toHaveBeenCalled();
  });
});
