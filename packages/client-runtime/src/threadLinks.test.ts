import { describe, expect, it } from "vite-plus/test";

import { resolveThreadLink } from "./threadLinks.ts";

const knownThreads = [
  { environmentId: "env-a" as never, threadId: "thread-1" as never },
  { environmentId: "env-b" as never, threadId: "thread-1" as never },
];

describe("resolveThreadLink", () => {
  it("resolves canonical links in the current environment first", () => {
    expect(
      resolveThreadLink({
        href: "p3://thread/thread-1",
        currentEnvironmentId: "env-b" as never,
        knownThreads,
      }),
    ).toMatchObject({ environmentId: "env-b", threadId: "thread-1" });
  });

  it("resolves a known canonical link across environments before using the fallback", () => {
    expect(
      resolveThreadLink({
        href: "p3://thread/thread-1",
        currentEnvironmentId: "env-new" as never,
        knownThreads,
      }),
    ).toMatchObject({ environmentId: "env-a", threadId: "thread-1" });
  });

  it("allows an unhydrated canonical link in the current environment", () => {
    expect(
      resolveThreadLink({
        href: "p3://thread/thread-new",
        currentEnvironmentId: "env-new" as never,
        knownThreads,
      }),
    ).toMatchObject({ environmentId: "env-new", threadId: "thread-new" });
  });

  it("resolves upstream t3-thread links like canonical P3 links", () => {
    expect(
      resolveThreadLink({
        href: "t3-thread://v1/thread-1",
        currentEnvironmentId: "env-b" as never,
        knownThreads,
      }),
    ).toMatchObject({ environmentId: "env-b", threadId: "thread-1" });
    expect(
      resolveThreadLink({
        href: "t3-thread://v1/thread-new",
        currentEnvironmentId: "env-new" as never,
        knownThreads,
      }),
    ).toMatchObject({ environmentId: "env-new", threadId: "thread-new" });
  });

  it("decodes a percent-encoded t3-thread id only when the written id is unknown", () => {
    const threads = [{ environmentId: "env-a" as never, threadId: "thread:project:1" as never }];
    expect(
      resolveThreadLink({
        href: "t3-thread://v1/thread%3Aproject%3A1",
        currentEnvironmentId: "env-b" as never,
        knownThreads: threads,
      }),
    ).toMatchObject({ environmentId: "env-a", threadId: "thread:project:1" });
  });

  it("prioritizes hash routes even when the inherited pathname is not root", () => {
    expect(
      resolveThreadLink({
        href: "#/env-a/thread-1",
        knownThreads,
        applicationHref: "https://app.t3.codes/oauth/callback",
      }),
    ).toMatchObject({ environmentId: "env-a", threadId: "thread-1" });
  });

  it("handles opaque desktop app URLs and relative routes", () => {
    expect(
      resolveThreadLink({
        href: "t3code://app/env-a/thread-1",
        knownThreads,
        applicationHref: "t3code://app/",
      }),
    ).toMatchObject({ environmentId: "env-a", threadId: "thread-1" });
    expect(
      resolveThreadLink({
        href: "/env-a/thread-1",
        knownThreads,
        applicationHref: "t3code-dev://app/",
      }),
    ).toMatchObject({ environmentId: "env-a", threadId: "thread-1" });
    expect(
      resolveThreadLink({
        href: "t3code-dev://app/#/env-a/thread-1",
        knownThreads,
        applicationHref: "t3code-dev://app/",
      }),
    ).toMatchObject({ environmentId: "env-a", threadId: "thread-1" });
  });

  it("leaves app settings and customize routes to the router", () => {
    for (const href of ["t3code://app/settings/connections", "t3code://app/customize/appearance"]) {
      expect(
        resolveThreadLink({ href, knownThreads: [], applicationHref: "t3code://app/" }),
      ).toBeNull();
    }
  });

  it("requires known shells before claiming unrelated loopback routes", () => {
    expect(
      resolveThreadLink({
        href: "http://127.0.0.1:49152/env-a/not-loaded",
        knownThreads,
        applicationHref: "http://127.0.0.1:3773/",
      }),
    ).toBeNull();
    expect(
      resolveThreadLink({
        href: "http://127.0.0.1:49152/env-a/thread-1",
        knownThreads,
        applicationHref: "http://127.0.0.1:3773/",
      }),
    ).toMatchObject({ environmentId: "env-a", threadId: "thread-1" });
  });

  it("does not hijack ordinary document fragments", () => {
    expect(
      resolveThreadLink({
        href: "#section",
        knownThreads,
        applicationHref: "https://app.t3.codes/env-a/thread-1",
      }),
    ).toBeNull();
  });

  it("accepts the app's own unhydrated route but does not claim public links", () => {
    expect(
      resolveThreadLink({
        href: "/env-new/thread-new",
        knownThreads,
        applicationHref: "https://app.t3.codes/",
      }),
    ).toBeNull();
    expect(
      resolveThreadLink({
        href: "/env-new/thread-new",
        knownThreads: [],
        applicationHref: "https://app.t3.codes/",
      }),
    ).toMatchObject({ environmentId: "env-new", threadId: "thread-new" });
    expect(
      resolveThreadLink({
        href: "https://example.com/env-a/thread-1",
        knownThreads,
        applicationHref: "https://app.t3.codes/",
      }),
    ).toBeNull();
    expect(
      resolveThreadLink({
        href: "//example.com/env-a/thread-1",
        knownThreads,
        applicationHref: "https://app.t3.codes/",
      }),
    ).toBeNull();
  });
});
