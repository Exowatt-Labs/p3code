#!/usr/bin/env node
// Maps a list of changed files (one per line on stdin) to the workspace
// packages the fast PR check must typecheck/test: the packages that own the
// files plus every package that depends on them. Prints GitHub Actions
// outputs (key=value) to stdout.
//
// Used by .github/workflows/exowatt-pr-check.yml. Exowatt-owned; kept out of
// scripts/ so upstream rebases never touch it.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const root = process.cwd();
const workspaceGlobs = ["apps/*", "infra/*", "packages/*", "oxlint-plugin-t3code", "scripts"];

// Not part of the P3 Code desktop distro; never checked in CI.
const excluded = new Set(["@t3tools/mobile", "@t3tools/marketing", "t3code-relay"]);
// The two big suites get their own sharded jobs: apps/server runs 200+ test
// files strictly serially, apps/web has ~290 files dominated by import time.
const serverPackage = "t3";
const webPackage = "@t3tools/web";

// Changes here never affect typecheck/test results.
const ignored = [
  /\.md$/i,
  /^docs\//,
  /^exowatt\/(?!affected-packages\.mjs$)/,
  // The PR Check workflow and its install action change how every job runs.
  /^\.github\/(?!workflows\/exowatt-pr-check\.yml$|actions\/vp-install\/)/,
  /^\.cursor\//,
  /^\.claude\//,
  /^\.vscode\//,
  /^\.devcontainer\//,
  /^packaging\//,
  /^LICENSE/,
];

function listPackages() {
  const packages = new Map();
  for (const glob of workspaceGlobs) {
    const dirs = glob.endsWith("/*")
      ? NodeFS.readdirSync(NodePath.join(root, glob.slice(0, -2)), { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => `${glob.slice(0, -2)}/${d.name}`)
      : [glob];
    for (const dir of dirs) {
      const manifestPath = NodePath.join(root, dir, "package.json");
      if (!NodeFS.existsSync(manifestPath)) continue;
      const manifest = JSON.parse(NodeFS.readFileSync(manifestPath, "utf8"));
      const deps = new Set(
        Object.keys({
          ...manifest.dependencies,
          ...manifest.devDependencies,
          ...manifest.peerDependencies,
          ...manifest.optionalDependencies,
        }),
      );
      packages.set(manifest.name, { dir, deps });
    }
  }
  return packages;
}

const packages = listPackages();
const changed = NodeFS.readFileSync(0, "utf8")
  .split("\n")
  .map((line) => line.trim())
  .filter(Boolean)
  .filter((file) => !ignored.some((pattern) => pattern.test(file)));

let all = false;
const touched = new Set();
for (const file of changed) {
  const owner = [...packages.entries()].find(([, { dir }]) => file.startsWith(`${dir}/`));
  if (owner) touched.add(owner[0]);
  else all = true; // root config, lockfile, patches, assets, ...
}

const selected = new Set(touched);
let grew = true;
while (grew) {
  grew = false;
  for (const [name, { deps }] of packages) {
    if (selected.has(name)) continue;
    if ([...deps].some((dep) => selected.has(dep))) {
      selected.add(name);
      grew = true;
    }
  }
}

const candidates = all ? [...packages.keys()] : [...selected];
const affected = candidates.filter((name) => !excluded.has(name));
const server = affected.includes(serverPackage);
const web = affected.includes(webPackage);
const others = affected.filter((name) => name !== serverPackage && name !== webPackage);

const filters = (names) => names.map((name) => `--filter ${JSON.stringify(name)}`).join(" ");

const outputs = {
  any: affected.length > 0 ? "true" : "false",
  server: server ? "true" : "false",
  web: web ? "true" : "false",
  others: others.length > 0 ? "true" : "false",
  typecheck_filters: filters(affected),
  test_filters: filters(others),
  summary: all
    ? `root-level change: all ${affected.length} packages`
    : affected.length > 0
      ? affected.join(", ")
      : "no package code changed",
};

for (const [key, value] of Object.entries(outputs)) console.log(`${key}=${value}`);
