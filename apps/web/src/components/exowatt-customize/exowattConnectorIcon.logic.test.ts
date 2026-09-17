import { assert, describe, it } from "vite-plus/test";

import {
  brandFill,
  connectorDisplayName,
  connectorMonogram,
  resolveConnectorGlyph,
} from "./exowattConnectorIcon.logic";

describe("connectorDisplayName", () => {
  it("drops Claude Code's claude.ai prefix and leaves other names alone", () => {
    assert.equal(connectorDisplayName("claude.ai Gmail"), "Gmail");
    assert.equal(
      connectorDisplayName("claude.ai Super Charles Personal"),
      "Super Charles Personal",
    );
    assert.equal(connectorDisplayName("monday"), "monday");
    assert.equal(connectorDisplayName("claude.ai "), "claude.ai ");
  });
});

describe("resolveConnectorGlyph", () => {
  it("tells Google's connectors apart by host and by name", () => {
    const gmail = resolveConnectorGlyph({
      name: "claude.ai Gmail",
      url: "https://gmailmcp.googleapis.com/mcp/v1",
    });
    const drive = resolveConnectorGlyph({
      name: "claude.ai Google Drive",
      url: "https://drivemcp.googleapis.com/mcp/v1",
    });
    const calendar = resolveConnectorGlyph({ name: "Google Calendar" });
    assert.equal(gmail.kind, "brand");
    assert.equal(drive.kind, "brand");
    assert.equal(calendar.kind, "brand");
    assert.equal(gmail.kind === "brand" && gmail.hex, "EA4335");
    assert.notEqual(
      gmail.kind === "brand" ? gmail.path : null,
      drive.kind === "brand" ? drive.path : null,
    );
    assert.notEqual(
      drive.kind === "brand" ? drive.path : null,
      calendar.kind === "brand" ? calendar.path : null,
    );
  });

  it("matches a brand on the host even when the name says nothing", () => {
    const glyph = resolveConnectorGlyph({ name: "work-board", url: "https://mcp.notion.com/mcp" });
    assert.equal(glyph.kind, "brand");
    assert.equal(glyph.title, "work-board");
  });

  it("does not let a short brand name match inside another word", () => {
    // "box" must not match "Dropbox-ish", "drive" must not match "overdrive".
    assert.equal(resolveConnectorGlyph({ name: "toolbox" }).kind, "monogram");
    assert.equal(resolveConnectorGlyph({ name: "claude.ai Box" }).kind, "brand");
  });

  it("recognises Exowatt's own servers and this P3 server", () => {
    assert.deepEqual(
      resolveConnectorGlyph({
        name: "claude.ai Platform Ops",
        url: "https://platform-ops.mcp.exowatt.com/mcp",
      }),
      { kind: "exowatt", title: "Platform Ops" },
    );
    assert.deepEqual(resolveConnectorGlyph({ name: "feads", url: null }), {
      kind: "exowatt",
      title: "feads",
    });
    assert.deepEqual(resolveConnectorGlyph({ name: "p3", url: "http://127.0.0.1:3773/mcp" }), {
      kind: "p3",
      title: "p3",
    });
    assert.deepEqual(resolveConnectorGlyph({ name: "P3 Code" }), { kind: "p3", title: "P3 Code" });
  });

  it("falls back to a monogram for brands with no mark on file", () => {
    assert.deepEqual(
      resolveConnectorGlyph({ name: "claude.ai Slack", url: "https://mcp.slack.com/mcp" }),
      { kind: "monogram", title: "Slack", letters: "SL" },
    );
    assert.deepEqual(resolveConnectorGlyph({ name: "claude.ai Super Charles" }), {
      kind: "monogram",
      title: "Super Charles",
      letters: "SC",
    });
  });

  it("survives a target that is a command line rather than a URL", () => {
    assert.equal(
      resolveConnectorGlyph({ name: "local-tool", url: "npx -y @example/server" }).kind,
      "monogram",
    );
  });
});

describe("connectorMonogram", () => {
  it("takes initials of two words or the first two letters of one", () => {
    assert.equal(connectorMonogram("Super Charles"), "SC");
    assert.equal(connectorMonogram("monday.com"), "MC");
    assert.equal(connectorMonogram("Zip"), "ZI");
    assert.equal(connectorMonogram("whitepaper-studio"), "WS");
    assert.equal(connectorMonogram(""), "?");
  });
});

describe("brandFill", () => {
  it("keeps saturated brand colors and drops near-black or near-white ones", () => {
    assert.equal(brandFill("EA4335"), "#EA4335");
    assert.equal(brandFill("4285F4"), "#4285F4");
    assert.equal(brandFill("000000"), null);
    assert.equal(brandFill("181717"), null);
    assert.equal(brandFill("FFFFFF"), null);
    assert.equal(brandFill("nope"), null);
  });
});
