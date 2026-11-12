import type { OrgSignInStatus } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolveP3CloudProfile } from "./p3Cloud.logic";

const status = (overrides: Partial<OrgSignInStatus>): OrgSignInStatus => ({
  phase: "signed-out",
  organization: "Exowatt",
  userCode: null,
  verifyUrl: null,
  expiresAt: null,
  person: null,
  tier: null,
  modelCount: null,
  message: null,
  progress: null,
  error: null,
  lastSyncedAt: null,
  ...overrides,
});

const ada = { email: "ada@example.com", displayName: "Ada Lovelace" };

describe("resolveP3CloudProfile", () => {
  it("shows the picture and name when signed in with a picture", () => {
    const avatarUrl = "https://lh3.googleusercontent.com/a/ada";
    expect(
      resolveP3CloudProfile(status({ phase: "ready", person: { ...ada, avatarUrl } })),
    ).toEqual({
      kind: "signed-in",
      name: "Ada Lovelace",
      email: "ada@example.com",
      avatarUrl,
      initials: "AL",
      pending: false,
    });
  });

  it("falls back to initials when signed in without a picture", () => {
    expect(resolveP3CloudProfile(status({ phase: "ready", person: ada }))).toMatchObject({
      kind: "signed-in",
      avatarUrl: null,
      initials: "AL",
    });
    expect(
      resolveP3CloudProfile(
        status({ phase: "ready", person: { email: "grace@example.com", displayName: "" } }),
      ),
    ).toMatchObject({ name: "grace@example.com", initials: "G" });
  });

  it("offers to connect when signed out, and shows the sign-in in progress", () => {
    expect(resolveP3CloudProfile(status({ phase: "signed-out" }))).toEqual({ kind: "signed-out" });
    expect(
      resolveP3CloudProfile(status({ phase: "waiting", flow: "browser", verifyUrl: "https://x" })),
    ).toEqual({ kind: "waiting", code: null });
    // The code flow, and a server from before the browser flow.
    expect(
      resolveP3CloudProfile(status({ phase: "waiting", flow: "code", userCode: "ABCD-EFGH" })),
    ).toEqual({ kind: "waiting", code: "ABCD-EFGH" });
    expect(resolveP3CloudProfile(status({ phase: "waiting", userCode: "ABCD-EFGH" }))).toEqual({
      kind: "waiting",
      code: "ABCD-EFGH",
    });
    expect(
      resolveP3CloudProfile(status({ phase: "setting-up", progress: "Installing bundles…" })),
    ).toEqual({ kind: "setting-up", progress: "Installing bundles…" });
  });

  it("keeps the person and marks pending approval", () => {
    expect(resolveP3CloudProfile(status({ phase: "pending-approval", person: ada }))).toMatchObject(
      { kind: "signed-in", name: "Ada Lovelace", pending: true },
    );
  });

  it("hides the row when sign-in is off or not loaded", () => {
    expect(resolveP3CloudProfile(status({ phase: "unavailable" }))).toBeNull();
    expect(resolveP3CloudProfile(null)).toBeNull();
  });
});
