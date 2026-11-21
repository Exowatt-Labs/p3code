#!/usr/bin/env node
// Fails when a P3 feature in exowatt/fork-features.json loses its import or mount, so an upstream
// merge cannot drop one silently. Runs in every PR (pr-check step fork-features, no install).
// Retiring a feature means moving it to "retired" with the PR and who decided.
// Usage: node exowatt/check-fork-features.mjs [--list]
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const root = NodePath.join(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const MANIFEST = "exowatt/fork-features.json";

const manifest = JSON.parse(NodeFS.readFileSync(NodePath.join(root, MANIFEST), "utf8"));
const features = manifest.features ?? [];
const retired = manifest.retired ?? [];

const problems = [];
const seen = new Set();
const cache = new Map();
const read = (file) => {
  if (!cache.has(file)) {
    const path = NodePath.join(root, file);
    cache.set(file, NodeFS.existsSync(path) ? NodeFS.readFileSync(path, "utf8") : null);
  }
  return cache.get(file);
};

for (const entry of [...features, ...retired]) {
  if (!entry.id) problems.push(`an entry in ${MANIFEST} has no id`);
  else if (seen.has(entry.id)) problems.push(`duplicate id ${entry.id} in ${MANIFEST}`);
  seen.add(entry.id);
}

for (const entry of retired) {
  if (!entry.retiredBy || !entry.decidedBy) {
    problems.push(`${entry.id}: a retired feature needs retiredBy (PR) and decidedBy (person)`);
  }
}

for (const feature of features) {
  if (!Array.isArray(feature.anchors) || feature.anchors.length === 0) {
    problems.push(`${feature.id}: no anchors, so nothing guards it`);
    continue;
  }
  for (const anchor of feature.anchors) {
    const source = read(anchor.file);
    if (source === null) {
      problems.push(`${feature.id} (${feature.title}): ${anchor.file} is gone`);
      continue;
    }
    for (const needle of anchor.contains ?? []) {
      if (!source.includes(needle)) {
        problems.push(
          `${feature.id} (${feature.title}): ${anchor.file} no longer contains ${JSON.stringify(needle)}`,
        );
      }
    }
  }
}

if (process.argv.includes("--list")) {
  for (const feature of features) console.log(`${feature.id}\t${feature.title}`);
  for (const entry of retired)
    console.log(`${entry.id}\tretired by ${entry.retiredBy}\t${entry.title}`);
}

if (problems.length > 0) {
  console.error(`fork-features: ${problems.length} P3 feature anchor(s) missing:\n`);
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error(
    `\nA P3 feature lost its wiring. Restore it, or follow it to its new home and update the anchor.` +
      `\nIf removing it is deliberate, move its entry from "features" to "retired" in ${MANIFEST}` +
      `\nwith retiredBy (the PR) and decidedBy (who), so the removal is reviewed, not a merge side effect.`,
  );
  process.exit(1);
}
console.log(
  `fork-features: ${features.length} P3 features wired, ${retired.length} retired on record.`,
);
