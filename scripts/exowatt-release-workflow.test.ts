// @effect-diagnostics nodeBuiltinImport:off - this test validates repository-owned pipeline files synchronously at module load.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

import { assert, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { fromYaml } from "@t3tools/shared/schemaYaml";

// The P3 release body is exowatt/release.sh: run by Roadrunner (Woodpecker, macOS agent,
// .woodpecker/release.yaml) or by hand on a Mac. It signs with exowatt/exo-macsign.

interface WhenClause {
  readonly event: string;
  readonly branch?: string;
  readonly evaluate?: string;
  readonly path?: { readonly exclude?: ReadonlyArray<string> };
}

interface Pipeline {
  readonly labels: Record<string, string>;
  readonly when: ReadonlyArray<WhenClause>;
  readonly clone: ReadonlyArray<{ readonly settings?: Record<string, unknown> }>;
  readonly steps: ReadonlyArray<{
    readonly name: string;
    readonly environment?: Record<string, { readonly from_secret?: string }>;
    readonly commands: ReadonlyArray<string>;
  }>;
}

const readRepoFile = (path: string) =>
  NodeFS.readFileSync(NodeURL.fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");
const readPipeline = (path: string) =>
  Schema.decodeSync(fromYaml(Schema.Unknown))(readRepoFile(path)) as Pipeline;

// Roadrunner's ci-dagger source mount excludes .woodpecker/ (the pipeline definitions are not part
// of what a CI run builds), so the pipeline-shape tests only run where the files exist (a checkout);
// the release.sh tests below run everywhere.
const hasPipelines = NodeFS.existsSync(
  NodeURL.fileURLToPath(new URL("../.woodpecker/release.yaml", import.meta.url)),
);
const itWithPipelines = it.runIf(hasPipelines);
const pipeline = hasPipelines ? readPipeline(".woodpecker/release.yaml") : (undefined as never);
const script = readRepoFile("exowatt/release.sh");

function whenFor(event: string): WhenClause {
  const clause = pipeline.when.find((candidate) => candidate.event === event);
  if (!clause) {
    throw new Error(`Missing release pipeline trigger: ${event}`);
  }
  return clause;
}

function before(earlier: string, later: string) {
  const a = script.indexOf(earlier);
  const b = script.indexOf(later);
  assert.isAbove(a, -1, `missing: ${earlier}`);
  assert.isAbove(b, -1, `missing: ${later}`);
  assert.isBelow(a, b, `${earlier} must come before ${later}`);
}

itWithPipelines("releases exowatt/main pushes on macOS, with the exo-macsign secrets", () => {
  assert.deepStrictEqual(pipeline.labels, { platform: "darwin/arm64", tier: "macos" });
  assert.deepStrictEqual(
    pipeline.when.map((clause) => clause.event),
    ["push", "manual"],
  );
  const push = whenFor("push");
  assert.equal(push.branch, "exowatt/main");
  assert.include(String(push.evaluate), 'not (CI_COMMIT_MESSAGE contains "[skip release]")');
  assert.include(
    String(push.evaluate),
    'not (CI_COMMIT_MESSAGE startsWith "exowatt: changelog: finalize ")',
  );
  assert.include(push.path?.exclude ?? [], "docs/**");
  assert.notInclude(push.path?.exclude ?? [], ".woodpecker/release.yaml");
  assert.notInclude(push.path?.exclude ?? [], "exowatt/release.sh");

  const manual = whenFor("manual");
  assert.equal(manual.branch, "exowatt/main");
  assert.equal(manual.evaluate, 'RELEASE == "1"');

  // Full history: the upstream-tag ancestry lookup and lineage checks need it.
  assert.equal(pipeline.clone[0]?.settings?.depth, 0);
  const [step] = pipeline.steps;
  assert.deepStrictEqual(step?.commands, ["bash exowatt/release.sh"]);
  assert.deepStrictEqual(
    Object.fromEntries(
      Object.entries(step?.environment ?? {}).map(([key, value]) => [key, value.from_secret]),
    ),
    {
      GH_TOKEN: "github_release_token",
      EXOWATT_MAIN_DEPLOY_KEY: "exowatt_main_deploy_key",
      P3_WATCH_EVENT_SECRET: "p3_watch_event_secret",
      EXO_MACSIGN_P12_BASE64: "exo_macsign_p12_base64",
      EXO_MACSIGN_P12_PASSWORD: "exo_macsign_p12_password",
      EXO_MACSIGN_ASC_KEY_P8_BASE64: "exo_macsign_asc_key_p8_base64",
      EXO_MACSIGN_ASC_KEY_ID: "exo_macsign_asc_key_id",
      EXO_MACSIGN_ASC_ISSUER: "exo_macsign_asc_issuer",
      EXO_MACSIGN_TEAM_ID: "exo_macsign_team_id",
    },
  );
});

it("numbers each release one above the highest existing P3 release tag", () => {
  const fn = /^next_release_number\(\) \{\n[\s\S]*?\n\}$/m.exec(script)?.[0];
  assert.isString(fn);
  const next = (lsRemote: string) =>
    NodeChildProcess.spawnSync("bash", ["-c", `${fn}\nnext_release_number`], {
      input: lsRemote,
      encoding: "utf8",
    });

  const tags = [
    "a\trefs/tags/v0.1.3-exowatt.223",
    "a\trefs/tags/v0.1.8-exowatt.1013",
    "a\trefs/tags/v0.1.8-exowatt.2232",
    "b\trefs/tags/v0.1.8-exowatt.2232^{}",
    "c\trefs/tags/v0.1.8-exowatt.2229",
    "d\trefs/tags/v0.1.8-nightly.20261101.9999",
    "e\trefs/tags/v0.1.8-exowatt.9999x",
  ].join("\n");
  const result = next(`${tags}\n`);
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), "2233");
  // A new upstream base keeps counting up: N is global, not per base version.
  assert.equal(
    next("a\trefs/tags/v0.2.0-exowatt.7\na\trefs/tags/v0.1.8-exowatt.2232\n").stdout.trim(),
    "2233",
  );
  // No release tag at all (failed listing): refuse rather than restart at 1.
  assert.notEqual(next("a\trefs/tags/v0.1.8\n").status, 0);

  before("next_release_number)", 'RELVER="${BASEVER}-exowatt.${RELEASE_NUMBER}"');
  assert.notInclude(script, "CI_PIPELINE_NUMBER + 1000");
});

it("stamps one version into the bundle, changelog, release and cask", () => {
  // A prerelease upstream tag (nightly) is stripped to X.Y.Z before stamping.
  assert.include(script, 'BASEVER="${BASEVER%%-*}"');
  before(
    'node scripts/update-release-package-versions.ts "${RELVER}"',
    "scripts/exowatt-changelog-finalize.ts",
  );
  assert.include(
    script,
    'git commit -q --no-verify -m "exowatt: changelog: finalize ${RELVER} [skip release]"',
  );
  assert.include(
    script,
    'git commit -q --no-verify --allow-empty -m "exowatt: upstream rebase ${TAG} [skip release]"',
  );
  before("scripts/exowatt-changelog-finalize.ts", 'build_dmg "${RELVER}"');
  assert.include(
    script,
    "--filter=@t3tools/desktop... --filter=t3... --filter=@t3tools/scripts...",
  );
  assert.include(script, "--frozen-lockfile");

  assert.include(script, 'OUT="P3-Code-${RELVER}-arm64.dmg"');
  assert.include(script, "-name 't3-*.tgz'");
  assert.include(script, 'SERVER_OUT="P3-Code-server-${RELVER}.tgz"');
  assert.include(script, '"${SERVER_OUT}.sha256"');
  assert.include(script, 'gh release create "v${RELVER}" "${ASSETS[@]}" --verify-tag');
  assert.include(script, './exowatt/render-cask.sh "${RELVER}" "${SHA256}" "${PHI_VERSION}"');
  // Announced after the cask bump, so `brew upgrade` is actionable when it is.
  before("render-cask.sh", "notify release_published");
  assert.include(script, "notify build_started");
  assert.include(script, "notify build_failed");
  assert.include(script, "notify rebase_conflict");
  assert.include(script, "https://p3-watch.apps.exowatt.com/api/pipeline-event");
});

it("never rewrites exowatt/main for a push or a stack already on the upstream tag", () => {
  assert.include(script, "git merge-base --is-ancestor HEAD origin/exowatt/main");
  assert.include(script, "LC_ALL=C sort -r | cut -f 2,3");
  // The forced rebuild exits the rebase branch before any `git rebase` runs, and only a
  // topology-preserving rebase replays exowatt/main's merges onto a new upstream tag.
  before("forced rebuild of HEAD without rebasing", "git rebase --rebase-merges --onto");
  assert.include(
    script,
    '[ "${CI_PIPELINE_EVENT}" != push ] && { [ "${REBASED}" = true ] || [ "${CHANGED}" = true ]; }',
  );
  assert.include(script, "--force-with-lease=");
  before("--force-with-lease=", "gh release create");
  // A push run publishes first and only then fast-forwards its changelog commit.
  before("render-cask.sh", '[ "${CI_PIPELINE_EVENT}" = push ] && [ "${CHANGED}" = true ]');
});

itWithPipelines("keeps a publish-nothing DMG check on the macOS agent", () => {
  const dmg = readPipeline(".woodpecker/dmg-check.yaml");
  assert.deepStrictEqual(dmg.labels, { platform: "darwin/arm64", tier: "macos" });
  assert.deepStrictEqual(dmg.when, [{ event: "manual", evaluate: 'DMG_CHECK == "1"' }]);
  before('if [ "${DMG_CHECK:-}" = 1 ]; then', "git fetch -q");
});

it("signs, notarizes and staples every release with exo-macsign, never a keychain", () => {
  for (const keychain of [
    "security ",
    "CSC_LINK",
    "notarytool",
    "codesign --sign",
    "APPLE_API_KEY",
  ]) {
    assert.notInclude(script, keychain);
  }
  assert.include(script, 'export EXO_MACSIGN="${PWD}/exowatt/exo-macsign"');
  assert.include(script, '"${EXO_MACSIGN}" doctor');
  // A release without credentials fails; only a DMG check may build unsigned.
  before('"${EXO_MACSIGN}" doctor', 'elif [ "${DMG_CHECK:-}" != 1 ]; then');
  before('elif [ "${DMG_CHECK:-}" != 1 ]; then', "a release must be signed");
  assert.include(script, 'T3CODE_DESKTOP_SIGNED="${SIGNED}" T3CODE_DESKTOP_DMG_ONLY=true');
  // The build's afterSign hook signs the app; after the build, outside the build lock, the app is
  // notarized and stapled inside the DMG, then the DMG is signed, notarized and stapled.
  before("locked pnpm install --frozen-lockfile", "build_dmg() {");
  before('locked env T3CODE_DESKTOP_SIGNED="${SIGNED}"', "    notarize_app_in_dmg\n");
  before(
    '"${EXO_MACSIGN}" notarize "${app}" --staple',
    '"${EXO_MACSIGN}" verify "${app}" --notarized',
  );
  assert.notInclude(script, 'locked "${EXO_MACSIGN}"');
  before("    notarize_app_in_dmg\n", '"${EXO_MACSIGN}" sign "${DMG}"');
  before('"${EXO_MACSIGN}" sign "${DMG}"', '"${EXO_MACSIGN}" notarize "${DMG}" --staple');
  before(
    '"${EXO_MACSIGN}" notarize "${DMG}" --staple',
    '"${EXO_MACSIGN}" verify "${DMG}" --notarized',
  );
  before(
    '"${EXO_MACSIGN}" verify "${DMG}" --notarized',
    "hdiutil attach -quiet -nobrowse -readonly",
  );
  before("build_dmg() {", 'build_dmg "0.0.0-dev.dmgcheck.${CI_PIPELINE_NUMBER:-local}"');
  assert.include(script, '"${PHI_VERSION}" > "${TAP}/Casks/p3-code.rb"');

  const cask = NodeChildProcess.execFileSync(
    "sh",
    ["exowatt/render-cask.sh", "1.2.3", "abc", "0.9.0"],
    { cwd: NodeURL.fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8" },
  );
  assert.notInclude(cask, "com.apple.quarantine");
  assert.notInclude(cask, "postflight");
  assert.include(cask, "notarized by Apple");
});

it("ships the exo-macsign the release and the afterSign hook run", () => {
  const tool = NodeURL.fileURLToPath(new URL("../exowatt/exo-macsign", import.meta.url));
  assert.notEqual(NodeFS.statSync(tool).mode & 0o111, 0);
  const version = NodeChildProcess.spawnSync("bash", [tool, "--help"], { encoding: "utf8" });
  assert.include(`${version.stdout}${version.stderr}`, "exo-macsign");
  assert.isFalse(
    NodeFS.existsSync(
      NodeURL.fileURLToPath(new URL("../.github/workflows/exowatt-release.yml", import.meta.url)),
    ),
  );
});
