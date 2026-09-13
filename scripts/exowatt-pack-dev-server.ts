// Exowatt distro: packs the worktree's built server (`apps/server/dist`) as a
// `0.0.0-dev.<sha>` P3 server tarball under apps/desktop/dev-resources/p3-server/
// so a dev desktop can install it on an SSH remote ("Push dev server to this
// host") as its own `versions/` entry beside the release server. Release builds
// use the same packer from scripts/build-desktop-artifact.ts.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EXOWATT_DEV_SERVER_VERSION_PREFIX } from "@t3tools/shared/exowatt";
import { fromYaml } from "@t3tools/shared/schemaYaml";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";

import serverPackageJson from "../apps/server/package.json" with { type: "json" };
import {
  ExowattRemoteServerPackageError,
  stageExowattRemoteServerPackage,
} from "./lib/exowatt-remote-server-package.ts";
import { resolveCatalogDependencies } from "./lib/resolve-catalog.ts";

/** Mirrors apps/desktop/src/ssh/ExowattRemoteServerSource.ts. */
export const EXOWATT_DEV_SERVER_STAGE_DIR = "apps/desktop/dev-resources";

const WorkspaceConfig = Schema.Struct({
  catalog: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  overrides: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
const decodeWorkspaceConfig = Schema.decodeEffect(fromYaml(WorkspaceConfig));

const RepoRoot = Effect.service(Path.Path).pipe(
  Effect.flatMap((path) => path.fromFileUrl(new URL("..", import.meta.url))),
);

/** `0.0.0-dev.<short sha>[.dirty]`: valid semver, sorts below every release. */
export function resolveExowattDevServerVersion(input: {
  readonly sha: string;
  readonly dirty: boolean;
}): string {
  const short = input.sha.trim().slice(0, 7).toLowerCase() || "unknown";
  return `${EXOWATT_DEV_SERVER_VERSION_PREFIX}${short}${input.dirty ? ".dirty" : ""}`;
}

const readGit = Effect.fn("exowattPackDevServer.readGit")(function* (
  repoRoot: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const output = yield* spawner
    .string(ChildProcess.make("git", args, { cwd: repoRoot }))
    .pipe(
      Effect.mapError(
        (cause) => new ExowattRemoteServerPackageError({ step: `running git ${args[0]}`, cause }),
      ),
    );
  return output.trim();
});

export const packExowattDevServer = Effect.fn("packExowattDevServer")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repoRoot = yield* RepoRoot;
  const serverDistDir = path.join(repoRoot, "apps/server/dist");
  if (
    !(yield* fs.exists(path.join(serverDistDir, "bin.mjs")).pipe(Effect.orElseSucceed(() => false)))
  ) {
    return yield* new ExowattRemoteServerPackageError({
      step: "locating apps/server/dist",
      detail: "Build the server first: vp run --filter t3 build:bundle",
    });
  }
  const workspace = yield* fs.readFileString(path.join(repoRoot, "pnpm-workspace.yaml")).pipe(
    Effect.flatMap(decodeWorkspaceConfig),
    Effect.mapError(
      (cause) =>
        new ExowattRemoteServerPackageError({ step: "reading pnpm-workspace.yaml", cause }),
    ),
  );
  const catalog = workspace.catalog ?? {};
  const resolve = (deps: Record<string, string>, label: string) =>
    Effect.try({
      try: () => resolveCatalogDependencies(deps, catalog, label),
      catch: (cause) =>
        new ExowattRemoteServerPackageError({ step: `resolving ${label} catalog specs`, cause }),
    });
  const dependencies = yield* resolve(serverPackageJson.dependencies, "apps/server");
  const overrides = yield* resolve(workspace.overrides ?? {}, "pnpm-workspace.yaml");
  const sha = yield* readGit(repoRoot, ["rev-parse", "HEAD"]);
  const dirty =
    (yield* readGit(repoRoot, ["status", "--porcelain", "--", "apps/server", "packages"])).length >
    0;
  const version = resolveExowattDevServerVersion({ sha, dirty });
  const staged = yield* stageExowattRemoteServerPackage({
    serverDistDir,
    stageResourcesDir: path.join(repoRoot, EXOWATT_DEV_SERVER_STAGE_DIR),
    version,
    dependencies,
    overrides,
  });
  yield* Effect.log(
    `[exowatt-pack-dev-server] Packed ${staged.archiveName} (${String(staged.bytes)} bytes, sha256 ${staged.sha256}) at ${staged.archivePath}`,
  );
  yield* Effect.log(
    `[exowatt-pack-dev-server] In the dev desktop, run "Push dev server to this host" from the command palette (or the connection banner) to install it on a remote.`,
  );
  return staged;
});

if (import.meta.main) {
  packExowattDevServer().pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
