#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalConsole:off - This release-boundary script edits a repository-owned source file before the Effect runtime starts.

import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

const CHANGELOG_PATH = NodeURL.fileURLToPath(
  new URL("../apps/web/src/components/exowatt/exowattChangelog.ts", import.meta.url),
);
const NEXT_VERSION_LINE = "    version: EXOWATT_CHANGELOG_NEXT_VERSION,";

export interface FinalizeExowattChangelogOptions {
  readonly version: string;
  readonly upstream: string;
  readonly date: string;
}

export interface FinalizeExowattChangelogResult {
  readonly changed: boolean;
  readonly source: string;
}

function assertValidOptions({ version, upstream, date }: FinalizeExowattChangelogOptions): void {
  if (!/^\d+\.\d+\.\d+-exowatt\.\d+$/u.test(version)) {
    throw new Error(`Invalid release version '${version}'. Expected X.Y.Z-exowatt.N.`);
  }
  if (!/^\d+\.\d+\.\d+$/u.test(upstream)) {
    throw new Error(`Invalid upstream version '${upstream}'. Expected X.Y.Z.`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date)) {
    throw new Error(`Invalid release date '${date}'. Expected YYYY-MM-DD.`);
  }
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error(`Invalid release date '${date}'. Expected a real calendar date.`);
  }
}

/**
 * Finalize the first changelog object without reformatting the rest of the
 * hand-edited feed. The item list is intentionally kept as source text so
 * wording, quoting, and titles survive a release automation run unchanged.
 */
export function finalizeExowattChangelogSource(
  source: string,
  options: FinalizeExowattChangelogOptions,
): FinalizeExowattChangelogResult {
  assertValidOptions(options);

  const nextStart = source.indexOf(`  {\n${NEXT_VERSION_LINE}`);
  if (nextStart < 0) {
    throw new Error("Could not find the top changelog next entry.");
  }

  const itemsStart = source.indexOf("    items: [", nextStart);
  if (itemsStart < 0) {
    throw new Error("Could not find the next entry item list.");
  }
  const itemsLineEnd = source.indexOf("\n", itemsStart);
  if (itemsLineEnd < 0) {
    throw new Error("Could not find the end of the next entry item list.");
  }
  if (/^    items: \[\],$/u.test(source.slice(itemsStart, itemsLineEnd))) {
    return { changed: false, source };
  }
  // The item list is either one line (`items: ["…"],`) or a multi-line block
  // closed by `    ],`. Searching only for the multi-line closer once ran past
  // a one-line list into the *next* release's object, which then received the
  // date meant for the new entry and left the new entry undated (0.0.42-exowatt.90).
  const itemsLine = source.slice(itemsStart, itemsLineEnd);
  const itemsEnd = /^    items: \[.*\],$/u.test(itemsLine)
    ? itemsLineEnd
    : source.indexOf("\n    ],", itemsStart);
  if (itemsEnd < 0) {
    throw new Error("Could not find the end of the next entry item list.");
  }
  if (
    itemsEnd !== itemsLineEnd &&
    source.slice(itemsStart + "    items: [".length, itemsEnd).trim() === ""
  ) {
    return { changed: false, source };
  }

  const objectEnd = source.indexOf("\n  },", itemsEnd);
  if (objectEnd < 0) {
    throw new Error("Could not find the end of the next changelog entry.");
  }
  const nextObjectEnd = objectEnd + "\n  },".length;
  const nextObject = source.slice(nextStart, nextObjectEnd);
  const finalizedObject = nextObject
    .replace(NEXT_VERSION_LINE, `    version: "${options.version}",`)
    .replace(/    upstream: "[^"]+",/u, `    upstream: "${options.upstream}",`);

  const datedObject = /\n    date: "[^"]+",/u.test(finalizedObject)
    ? finalizedObject.replace(/\n    date: "[^"]+",/u, `\n    date: "${options.date}",`)
    : finalizedObject.replace(/(    version: "[^"]+",\n)/u, `$1    date: "${options.date}",\n`);

  if ((nextObject.match(/^    version: /gmu) ?? []).length !== 1) {
    throw new Error("The next changelog entry slice spans more than one release object.");
  }
  if (!datedObject.includes(`\n    date: "${options.date}",`)) {
    throw new Error(`Finalized entry '${options.version}' did not receive date '${options.date}'.`);
  }

  const freshNextEntry = `  {\n${NEXT_VERSION_LINE}\n    upstream: "${options.upstream}",\n    items: [],\n  },\n`;
  return {
    changed: true,
    source: `${source.slice(0, nextStart)}${freshNextEntry}${datedObject}${source.slice(nextObjectEnd)}`,
  };
}

function parseOptions(argv: ReadonlyArray<string>): FinalizeExowattChangelogOptions {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (!flag?.startsWith("--")) {
      throw new Error(`Unexpected argument '${flag ?? ""}'.`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for '${flag}'.`);
    }
    values.set(flag.slice(2), value);
    index += 1;
  }

  const version = values.get("version");
  const upstream = values.get("upstream");
  const date = values.get("date");
  if (!version || !upstream || !date) {
    throw new Error(
      "Usage: exowatt-changelog-finalize --version X.Y.Z-exowatt.N --upstream X.Y.Z --date YYYY-MM-DD",
    );
  }
  return { version, upstream, date };
}

export function finalizeExowattChangelogFile(
  filePath: string,
  options: FinalizeExowattChangelogOptions,
): FinalizeExowattChangelogResult {
  const source = NodeFS.readFileSync(filePath, "utf8");
  const result = finalizeExowattChangelogSource(source, options);
  if (result.changed) {
    NodeFS.writeFileSync(filePath, result.source);
  }
  return result;
}

if (import.meta.main) {
  try {
    const result = finalizeExowattChangelogFile(
      CHANGELOG_PATH,
      parseOptions(process.argv.slice(2)),
    );
    if (result.changed) {
      console.log("finalized Exowatt changelog next entry");
    } else {
      console.log("nothing to finalize");
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
