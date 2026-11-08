#!/usr/bin/env node
// Guards MINIMUM_PHI_VERSION and RECOMMENDED_PHI_VERSION (apps/server/src/provider/phi/PhiRpc.ts)
// against the Forca feed's `latest.version`: a version above it strands users or no-ops the Phi
// auto-update. Exit 0 ok (or feed unreachable without --strict), 1 floor > latest or unreadable,
// 2 feed unreachable under --strict. Flags: --print (recommended version), --strict.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const root = NodePath.join(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const SOURCE = "apps/server/src/provider/phi/PhiRpc.ts";
const FEED_TIMEOUT_MS = 10_000;

function readConstant(source, name) {
  const match = source.match(new RegExp(`export const ${name} = "([^"]+)";`));
  return match?.[1] ?? null;
}

// Mirrors packages/shared/src/semver.ts: numeric identifiers compare as
// numbers, a release outranks its prereleases, and a longer prerelease of the
// same prefix is newer (exo.10 > exo.9 > exo).
function parse(version) {
  const [main = "", prerelease] = version.trim().replace(/^v/, "").split("-", 2);
  const parts = main.split(".").map((part) => Number.parseInt(part, 10));
  if (parts.length !== 3 || parts.some((part) => !Number.isInteger(part))) return null;
  return { parts, prerelease: prerelease ? prerelease.split(".").filter(Boolean) : [] };
}

function compareIdentifier(left, right) {
  const leftNumeric = /^\d+$/.test(left);
  const rightNumeric = /^\d+$/.test(right);
  if (leftNumeric && rightNumeric) return Number(left) - Number(right);
  if (leftNumeric) return -1;
  if (rightNumeric) return 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

export function compareVersions(left, right) {
  const a = parse(left);
  const b = parse(right);
  if (!a || !b) return left.localeCompare(right);
  for (let index = 0; index < 3; index += 1) {
    if (a.parts[index] !== b.parts[index]) return a.parts[index] - b.parts[index];
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const l = a.prerelease[index];
    const r = b.prerelease[index];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    const comparison = compareIdentifier(l, r);
    if (comparison !== 0) return comparison;
  }
  return 0;
}

// Same rule as PhiRpc.ts: a release floor ("0.83.0") is satisfied by its own
// prereleases (0.83.0-exo.N), a prerelease floor compares in full.
function meetsFloor(version, floor) {
  const candidate = floor.includes("-") ? version : version.split("-")[0];
  return compareVersions(candidate, floor) >= 0;
}

async function fetchLatest(feedUrl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FEED_TIMEOUT_MS);
  try {
    const response = await fetch(feedUrl, {
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const manifest = await response.json();
    const latest = manifest?.latest?.version;
    if (typeof latest !== "string" || latest.trim().length === 0) {
      throw new Error("feed has no latest.version");
    }
    return latest.trim();
  } finally {
    clearTimeout(timer);
  }
}

async function main(argv) {
  const strict = argv.includes("--strict");
  const printOnly = argv.includes("--print");
  const source = NodeFS.readFileSync(NodePath.join(root, SOURCE), "utf8");
  const floor = readConstant(source, "MINIMUM_PHI_VERSION");
  const recommended = readConstant(source, "RECOMMENDED_PHI_VERSION");
  // The feed URL is a field of PHI_DISTRIBUTION, not its own constant.
  const feedUrl = source.match(/versionsManifestUrl: "([^"]+)",/)?.[1] ?? null;
  if (!floor || !parse(floor)) {
    console.error(
      `::error::Could not read MINIMUM_PHI_VERSION as a string literal from ${SOURCE}.`,
    );
    return 1;
  }
  if (!recommended || !parse(recommended)) {
    console.error(
      `::error::Could not read RECOMMENDED_PHI_VERSION as a string literal from ${SOURCE}.`,
    );
    return 1;
  }
  if (!meetsFloor(recommended, floor)) {
    console.error(
      `::error::RECOMMENDED_PHI_VERSION v${recommended} is below MINIMUM_PHI_VERSION v${floor}; the probe would auto-update to a Phi it then rejects.`,
    );
    return 1;
  }
  if (printOnly) {
    console.log(recommended);
    return 0;
  }
  if (!feedUrl) {
    console.error(`::error::Could not read PHI_DISTRIBUTION.versionsManifestUrl from ${SOURCE}.`);
    return 1;
  }

  let latest;
  try {
    latest = await fetchLatest(feedUrl);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (strict) {
      console.error(`::error::Phi versions feed unreachable (${feedUrl}): ${reason}`);
      return 2;
    }
    console.log(
      `::warning::Phi versions feed unreachable from this runner (${reason}); floor v${floor} / recommended v${recommended} not verified against the feed. Run \`node exowatt/check-phi-floor.mjs --strict\` on the work network.`,
    );
    return 0;
  }

  // recommended >= floor was checked above, so this covers both constants.
  if (!meetsFloor(latest, recommended)) {
    console.error(
      `::error::P3 asks for Phi v${recommended} (floor v${floor}) but the Forca feed only publishes v${latest}. Nobody can install a Phi that satisfies this — ship the Phi release first, or lower the version.`,
    );
    return 1;
  }
  console.log(
    `Phi floor v${floor} and recommended v${recommended} are satisfiable: feed publishes v${latest}.`,
  );
  return 0;
}

if (process.argv[1] && NodeURL.fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = await main(process.argv.slice(2));
}
