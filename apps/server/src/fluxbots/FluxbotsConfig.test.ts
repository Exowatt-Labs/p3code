import { describe, expect, it } from "@effect/vitest";

import {
  projectAttention,
  FLUXBOTS_TOKEN_REJECTED,
  fluxbotsHttpFailure,
  isAllowedFluxbotsRequestUrl,
  projectThreadMessages,
  redactFluxbotsSecrets,
  resolveFluxbotsCredential,
} from "./FluxbotsConfig.ts";

describe("resolveFluxbotsCredential", () => {
  it("prefers the environment token, then the stored one", () => {
    const env = { P3_FLUXBOTS_TOKEN: " fxb_env " };
    expect(resolveFluxbotsCredential({ token: "fxb_saved" }, env)).toMatchObject({
      token: "fxb_env",
      tokenSource: "environment",
    });
    expect(resolveFluxbotsCredential({ token: "fxb_saved" }, {})).toMatchObject({
      token: "fxb_saved",
      tokenSource: "settings",
    });
    expect(resolveFluxbotsCredential({ token: "  " }, { P3_FLUXBOTS_TOKEN: "" })).toEqual({
      token: null,
      tokenSource: "none",
      baseUrl: "https://fluxbots.apps.exowatt.com",
      lightspeedUrl: "https://lightspeed.exowatt.com",
    });
    expect(
      resolveFluxbotsCredential(
        {},
        {
          P3_FLUXBOTS_URL: "fluxbots.staging.exowatt.com/x",
          P3_LIGHTSPEED_URL: "https://ls.example/x",
        },
      ),
    ).toMatchObject({
      baseUrl: "https://fluxbots.staging.exowatt.com",
      lightspeedUrl: "https://ls.example",
    });
  });

  it("never sends the token to an address off the exowatt.com allowlist", () => {
    for (const baseUrl of [
      "https://evil.example.com",
      "http://fluxbots.apps.exowatt.com",
      "https://exowatt.com.evil.example",
      "https://user:pw@fluxbots.apps.exowatt.com",
    ]) {
      expect(resolveFluxbotsCredential({ baseUrl }, { P3_FLUXBOTS_URL: baseUrl }).baseUrl).toBe(
        "https://fluxbots.apps.exowatt.com",
      );
    }
    expect(resolveFluxbotsCredential({ baseUrl: "http://127.0.0.1:4321/" }, {}).baseUrl).toBe(
      "http://127.0.0.1:4321",
    );
  });
});

describe("isAllowedFluxbotsRequestUrl", () => {
  it("allows exowatt.com https and loopback, nothing else", () => {
    expect(isAllowedFluxbotsRequestUrl("https://fluxbots.apps.exowatt.com/v1/bots")).toBe(true);
    expect(isAllowedFluxbotsRequestUrl("http://localhost:8080/v1/bots")).toBe(true);
    expect(isAllowedFluxbotsRequestUrl("https://evil.example.com/v1/bots")).toBe(false);
    expect(isAllowedFluxbotsRequestUrl("http://fluxbots.apps.exowatt.com/v1/bots")).toBe(false);
    expect(isAllowedFluxbotsRequestUrl("not a url")).toBe(false);
  });
});

describe("fluxbotsHttpFailure", () => {
  it("names the fix for a rejected token and keeps the status", () => {
    for (const status of [401, 403]) {
      const error = fluxbotsHttpFailure("listBots", status, null);
      expect(error.reason).toBe(FLUXBOTS_TOKEN_REJECTED);
      expect(error.httpStatus).toBe(status);
    }
    expect(fluxbotsHttpFailure("readThread", 404, null).reason).toMatch(/^Not found/);
    expect(
      fluxbotsHttpFailure("sendMessage", 422, { error: { message: "bad fxb_abc123" } }).reason,
    ).toBe("FluxBots answered 422: bad fxb_…");
    expect(fluxbotsHttpFailure("attention", 503, "<html>").reason).toBe("FluxBots answered 503.");
  });

  it("redacts tokens", () => {
    expect(redactFluxbotsSecrets("Bearer fxb_A-b_9 failed")).toBe("Bearer fxb_… failed");
  });
});

describe("projectThreadMessages", () => {
  it("renders text and asks oldest first, chips the rest, and hides working chatter", () => {
    const page = projectThreadMessages({
      nextCursor: "41",
      items: [
        {
          id: "m3",
          seq: 44,
          authorKind: "bot",
          runId: "run_1",
          createdAt: "2026-11-21T10:02:00Z",
          blocks: [
            { type: "steps", steps: [] },
            { type: "text", text: "Done. **Shipped**." },
            { type: "file", fileId: "f1" },
            { type: "steps", steps: [] },
            { type: "new_kind_p3_never_saw" },
          ],
          reactions: [],
        },
        {
          id: "m2",
          seq: 43,
          authorKind: "bot",
          createdAt: "2026-11-21T10:01:00Z",
          blocks: [{ type: "text", text: "[working: reading the repo]" }],
        },
        {
          id: "m1b",
          seq: 42,
          authorKind: "bot",
          createdAt: "2026-11-21T10:00:30Z",
          blocks: [
            {
              type: "ask",
              requestId: "req_1",
              kind: "approval",
              prompt: "Push to main?",
              status: "pending",
              options: ["approve"],
            },
          ],
        },
        {
          id: "m1",
          seq: 41,
          authorKind: "user",
          createdAt: "2026-11-21T10:00:00Z",
          blocks: [{ type: "text", text: "Ship it" }],
        },
        { id: "broken", seq: "x" },
      ],
    });
    expect(page.nextBefore).toBe(41);
    expect(page.items.map((message) => message.id)).toEqual(["m1", "m1b", "m3"]);
    expect(page.items[1]).toMatchObject({
      text: "",
      asks: [{ requestId: "req_1", prompt: "Push to main?", status: "pending" }],
      chips: [],
    });
    expect(page.items[2]).toMatchObject({
      text: "Done. **Shipped**.",
      chips: ["steps", "file", "new_kind_p3_never_saw"],
      runId: "run_1",
    });
  });

  it("has no older page without a numeric cursor", () => {
    expect(projectThreadMessages({ items: [] }).nextBefore).toBeNull();
    expect(projectThreadMessages("nope")).toEqual({ items: [], nextBefore: null });
  });
});

describe("projectAttention", () => {
  it("keeps an unknown kind as waiting instead of dropping it", () => {
    const items = projectAttention({
      items: [
        { botId: "b1", kind: "ask", requestId: "r1", since: "2026-11-21T00:00:00Z" },
        { botId: "b1", kind: "brand_new_kind", since: "2026-11-21T00:00:00Z" },
      ],
    });
    expect(items.map((item) => item.kind)).toEqual(["ask", "waiting"]);
  });
});

describe("projectThreadMessages working filter", () => {
  it("hides working chatter from bots only", () => {
    const working = { type: "text", text: "[working: reading]" };
    const page = projectThreadMessages({
      items: [
        {
          id: "m2",
          seq: 2,
          authorKind: "bot",
          blocks: [working],
          createdAt: "2026-11-21T00:00:01Z",
        },
        {
          id: "m1",
          seq: 1,
          authorKind: "user",
          blocks: [working],
          createdAt: "2026-11-21T00:00:00Z",
        },
      ],
    });
    expect(page.items.map((message) => message.id)).toEqual(["m1"]);
  });
});
