import { describe, expect, it, vi } from "vite-plus/test";

import { navigateToMobileThreadLink } from "./thread-link-navigation";

const knownThreads = [
  { environmentId: "env-a" as never, threadId: "thread-1" as never },
  { environmentId: "env-b" as never, threadId: "thread-1" as never },
];

describe("navigateToMobileThreadLink", () => {
  it("navigates canonical links in the current environment first", () => {
    const navigate = vi.fn();

    expect(
      navigateToMobileThreadLink({
        href: "p3://thread/thread-1",
        currentEnvironmentId: "env-b" as never,
        knownThreads,
        navigate,
      }),
    ).toBe(true);
    expect(navigate).toHaveBeenCalledWith({ environmentId: "env-b", threadId: "thread-1" });
  });

  it("navigates to a known thread in another environment", () => {
    const navigate = vi.fn();

    expect(
      navigateToMobileThreadLink({
        href: "p3://thread/thread-1",
        currentEnvironmentId: "env-missing" as never,
        knownThreads,
        navigate,
      }),
    ).toBe(true);
    expect(navigate).toHaveBeenCalledWith({ environmentId: "env-a", threadId: "thread-1" });
  });

  it("leaves non-thread links to the normal markdown handler", () => {
    const navigate = vi.fn();

    expect(
      navigateToMobileThreadLink({
        href: "https://accounts.example.com/oauth/callback",
        currentEnvironmentId: "env-a" as never,
        knownThreads,
        navigate,
      }),
    ).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });
});
