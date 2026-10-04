// @effect-diagnostics nodeBuiltinImport:off - this test validates a repository-owned YAML file synchronously at module load.
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

import { assert, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { fromYaml } from "@t3tools/shared/schemaYaml";

interface WorkflowStep {
  readonly env?: Record<string, unknown>;
  readonly id?: string;
  readonly name?: string;
  readonly run?: string;
  readonly uses?: string;
  readonly with?: Record<string, unknown>;
}

interface ReleaseWorkflow {
  readonly jobs: {
    readonly release: {
      readonly "runs-on": string;
      readonly steps: ReadonlyArray<WorkflowStep>;
    };
  };
}

const workflowPath = NodeURL.fileURLToPath(
  new URL("../.github/workflows/exowatt-release.yml", import.meta.url),
);
const workflow = Schema.decodeUnknownSync(fromYaml(Schema.Unknown))(
  NodeFS.readFileSync(workflowPath, "utf8"),
) as ReleaseWorkflow;
const release = workflow.jobs.release;

function stepNamed(name: string): WorkflowStep {
  const step = release.steps.find((candidate) => candidate.name === name);
  if (!step) {
    throw new Error(`Missing release workflow step: ${name}`);
  }
  return step;
}

it("keeps the P3 release deterministic and desktop-only", () => {
  assert.equal(release["runs-on"], "macos-15");
  assert.deepStrictEqual(stepNamed("Check out patch branch").with, {
    ref: "exowatt/main",
    "fetch-depth": 0,
  });

  const install = stepNamed("Install desktop dependencies").run ?? "";
  assert.include(install, "--frozen-lockfile");
  assert.include(install, "--filter=@t3tools/desktop...");
  assert.include(install, "--filter=t3...");
  assert.include(install, "--filter=@t3tools/scripts...");
  assert.notInclude(install, "mobile");

  const build = stepNamed("Build unsigned arm64 DMG");
  assert.equal(build.run, "vp run dist:desktop:dmg:arm64");
  assert.equal(build.env?.T3CODE_DESKTOP_SIGNED, "false");
  assert.equal(build.env?.T3CODE_DESKTOP_DMG_ONLY, "true");
  assert.equal(build.env?.T3CODE_DESKTOP_VERSION, "${{ steps.release_version.outputs.relver }}");
});

it("stamps one release version into the app bundle, updater, and published assets", () => {
  const stamp = stepNamed("Stamp P3 release version");
  assert.equal(stamp.id, "release_version");
  // A prerelease upstream tag (nightly) is stripped to X.Y.Z before stamping.
  assert.include(stamp.run ?? "", 'BASEVER="${BASEVER%%-*}"');
  assert.include(stamp.run ?? "", 'RELVER="${BASEVER}-exowatt.${GITHUB_RUN_NUMBER}"');
  assert.include(stamp.run ?? "", 'node scripts/update-release-package-versions.ts "${RELVER}"');
  assert.include(stamp.run ?? "", 'echo "relver=${RELVER}" >> "${GITHUB_OUTPUT}"');

  const stampIndex = release.steps.indexOf(stamp);
  const finalize = stepNamed("Finalize Exowatt changelog");
  assert.equal(finalize.id, "finalize_changelog");
  assert.include(finalize.run ?? "", "scripts/exowatt-changelog-finalize.ts");
  assert.include(finalize.run ?? "", '--version "${RELVER}"');
  assert.include(finalize.run ?? "", '--upstream "$(v="${TAG#v}"; echo "${v%%-*}")"');
  assert.include(finalize.run ?? "", 'git commit -m "exowatt: changelog: finalize ${RELVER}"');
  const buildIndex = release.steps.indexOf(stepNamed("Build unsigned arm64 DMG"));
  const finalizeIndex = release.steps.indexOf(finalize);
  assert.isBelow(stampIndex, finalizeIndex);
  assert.isBelow(finalizeIndex, buildIndex);

  const publish = stepNamed("Publish release");
  assert.equal(publish.env?.RELVER, "${{ steps.release_version.outputs.relver }}");
  assert.notInclude(publish.run ?? "", 'RELVER="${BASEVER}-exowatt.${GITHUB_RUN_NUMBER}"');
});

it("never rewrites exowatt/main when the stack is already on the upstream tag", () => {
  const rebase = stepNamed("Rebase patch stack onto upstream tag");
  assert.equal(rebase.id, "rebase");
  const script = rebase.run ?? "";
  assert.include(script, 'echo "rebased=false" >> "${GITHUB_OUTPUT}"');
  assert.include(script, 'echo "rebased=true" >> "${GITHUB_OUTPUT}"');
  // The forced-rebuild branch must exit before any `git rebase` runs.
  const forcedRebuild = script.indexOf('echo "rebased=false"');
  // exowatt/main carries merge commits and duplicate lineages; only a
  // topology-preserving rebase replays it cleanly onto a new upstream tag.
  const rebaseCall = script.indexOf("git rebase --rebase-merges --onto");
  assert.isAbove(forcedRebuild, -1);
  assert.isAbove(rebaseCall, forcedRebuild);

  const push = stepNamed("Push release patch branch") as WorkflowStep & { readonly if?: string };
  assert.include(String(push.if), "steps.rebase.outputs.rebased == 'true'");
  assert.include(String(push.if), "steps.finalize_changelog.outputs.changed == 'true'");
  assert.include(String(push.run), "--force-with-lease");
});

it("attaches the bundled P3 server tarball to the release for remote hosts", () => {
  const publish = stepNamed("Publish release").run ?? "";
  assert.include(publish, "-name 't3-*.tgz'");
  assert.include(publish, 'SERVER_OUT="P3-Code-server-${RELVER}.tgz"');
  assert.include(publish, '"${SERVER_OUT}.sha256"');
  assert.include(publish, 'gh release create "v${RELVER}" "${ASSETS[@]}"');
});

it("keys reusable native downloads to their complete inputs", () => {
  const electron = stepNamed("Cache Electron downloads");
  assert.equal(electron.uses, "actions/cache@v6");
  assert.include(
    String(electron.with?.key),
    "hashFiles('pnpm-lock.yaml', 'apps/desktop/package.json')",
  );
  assert.notProperty(electron.with ?? {}, "restore-keys");

  const resourceMonitor = stepNamed("Cache resource monitor");
  assert.equal(resourceMonitor.id, "resource_monitor_cache");
  assert.include(
    String(resourceMonitor.with?.key),
    "hashFiles('native/resource-monitor/Cargo.lock', 'native/resource-monitor/Cargo.toml', 'native/resource-monitor/src/**')",
  );
  assert.notProperty(resourceMonitor.with ?? {}, "restore-keys");

  const build = stepNamed("Build unsigned arm64 DMG");
  assert.include(
    String(build.env?.T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR),
    "steps.resource_monitor_cache.outputs.cache-hit",
  );
});
