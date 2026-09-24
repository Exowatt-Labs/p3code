import { describe, expect, it } from "vite-plus/test";

import { finalizeExowattChangelogSource } from "./exowatt-changelog-finalize.ts";

const source = `export const EXOWATT_CHANGELOG = [
  {
    version: EXOWATT_CHANGELOG_NEXT_VERSION,
    upstream: "0.0.38",
    title: "Queued work",
    items: [
      "Keep this exact bullet, including [brackets].",
      'Keep this quoted item too.',
    ],
  },
  {
    version: "0.0.38-exowatt.51",
    date: "2026-09-12",
    upstream: "0.0.38",
    items: ["Older."],
  },
];
`;

describe("exowatt-changelog-finalize", () => {
  it("finalizes a populated next entry and inserts an empty one above it", () => {
    const result = finalizeExowattChangelogSource(source, {
      version: "0.0.40-exowatt.52",
      upstream: "0.0.40",
      date: "2026-09-13",
    });

    expect(result.changed).toBe(true);
    expect(result.source).toContain(`version: EXOWATT_CHANGELOG_NEXT_VERSION,
    upstream: "0.0.40",
    items: [],`);
    expect(result.source).toContain(`version: "0.0.40-exowatt.52",
    date: "2026-09-13",
    upstream: "0.0.40",
    title: "Queued work",
    items: [
      "Keep this exact bullet, including [brackets].",
      'Keep this quoted item too.',`);
    expect(result.source).toContain('version: "0.0.38-exowatt.51"');
  });

  it("does nothing for an empty next entry and is idempotent", () => {
    const finalized = finalizeExowattChangelogSource(source, {
      version: "0.0.40-exowatt.52",
      upstream: "0.0.40",
      date: "2026-09-13",
    });
    const secondRun = finalizeExowattChangelogSource(finalized.source, {
      version: "0.0.40-exowatt.53",
      upstream: "0.0.40",
      date: "2026-09-14",
    });

    expect(secondRun).toEqual({ changed: false, source: finalized.source });
  });

  it("does nothing when next is already empty", () => {
    const empty = source.replace(
      /    title: "Queued work",\n    items: \[[\s\S]*?\n    \],/u,
      "    items: [],",
    );
    const result = finalizeExowattChangelogSource(empty, {
      version: "0.0.40-exowatt.52",
      upstream: "0.0.40",
      date: "2026-09-13",
    });

    expect(result).toEqual({ changed: false, source: empty });
  });

  it("dates a one-line item list without touching the release below it", () => {
    // Regression: 0.0.42-exowatt.90 shipped undated because the object end was
    // searched from a multi-line `],` closer that a one-line list never has.
    const oneLine = `export const EXOWATT_CHANGELOG = [
  {
    version: EXOWATT_CHANGELOG_NEXT_VERSION,
    upstream: "0.0.42",
    items: ["The Hub no longer includes code files."],
  },
  {
    version: "0.0.42-exowatt.89",
    date: "2026-09-22",
    upstream: "0.0.42",
    items: ["Older bullet."],
  },
];
`;
    const result = finalizeExowattChangelogSource(oneLine, {
      version: "0.0.42-exowatt.90",
      upstream: "0.0.42",
      date: "2026-09-23",
    });
    expect(result.changed).toBe(true);
    expect(result.source).toContain(`version: "0.0.42-exowatt.90",
    date: "2026-09-23",
    upstream: "0.0.42",
    items: ["The Hub no longer includes code files."],`);
    expect(result.source).toContain(`version: "0.0.42-exowatt.89",
    date: "2026-09-22",`);
  });
});
