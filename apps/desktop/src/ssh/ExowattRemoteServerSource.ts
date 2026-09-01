// Exowatt distro: locates the P3 server tarball that the desktop build ships
// under `Contents/Resources/p3-server/` (staged by
// scripts/lib/exowatt-remote-server-package.ts) so SSH remotes can be
// bootstrapped with the P3 server instead of upstream `t3@<version>`.
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import {
  makeExowattPrepareRemoteRunner,
  type ExowattRemoteServerPackageSource,
} from "@t3tools/ssh/exowattRemoteServer";
import { SshLaunchError } from "@t3tools/ssh/errors";
import type { SshPrepareRemoteRunner } from "@t3tools/ssh/tunnel";

import serverPackageJson from "../../../server/package.json" with { type: "json" };

/** Must match EXOWATT_REMOTE_SERVER_RESOURCE_DIR / _HASH_SUFFIX in the build script. */
export const EXOWATT_REMOTE_SERVER_RESOURCE_DIR = "p3-server";
export const EXOWATT_REMOTE_SERVER_HASH_SUFFIX = ".sha256";

const SHA256_PATTERN = /^[0-9a-f]{64}$/;

export function resolveExowattRemoteServerArchiveName(version: string): string {
  return `${serverPackageJson.name}-${version}.tgz`;
}

export function resolveExowattRemoteServerArchivePath(input: {
  readonly path: Path.Path;
  readonly resourcesPath: string;
  readonly appVersion: string;
}): string {
  return input.path.join(
    input.resourcesPath,
    EXOWATT_REMOTE_SERVER_RESOURCE_DIR,
    resolveExowattRemoteServerArchiveName(input.appVersion),
  );
}

/** Parses the `<sha256>  <file>` sidecar written next to the tarball. */
export function parseExowattRemoteServerHash(content: string): Option.Option<string> {
  const digest = content.trim().split(/\s+/u)[0]?.toLowerCase() ?? "";
  return SHA256_PATTERN.test(digest) ? Option.some(digest) : Option.none();
}

/**
 * Returns the bundled P3 server package when this build ships one. Development
 * builds and builds without the resource resolve to `none`, in which case the
 * remote bootstrap keeps upstream behaviour (npx `t3@<version>`).
 */
export const resolveExowattRemoteServerSource = Effect.fn(
  "desktop/ssh/ExowattRemoteServerSource.resolve",
)(function* (input: { readonly resourcesPath: string; readonly appVersion: string }) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const archivePath = resolveExowattRemoteServerArchivePath({ path, ...input });
  const hashPath = `${archivePath}${EXOWATT_REMOTE_SERVER_HASH_SUFFIX}`;
  const exists = yield* fs.exists(archivePath).pipe(Effect.orElseSucceed(() => false));
  if (!exists) return Option.none<ExowattRemoteServerPackageSource>();
  const hash = yield* fs.readFileString(hashPath).pipe(
    Effect.map(parseExowattRemoteServerHash),
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  if (Option.isNone(hash)) {
    yield* Effect.logWarning(
      `P3 remote server package at ${archivePath} has no valid ${EXOWATT_REMOTE_SERVER_HASH_SUFFIX} sidecar; remote hosts will fall back to the upstream t3 server.`,
    );
    return Option.none<ExowattRemoteServerPackageSource>();
  }
  const source: ExowattRemoteServerPackageSource = {
    version: input.appVersion,
    sha256: hash.value,
    archiveName: resolveExowattRemoteServerArchiveName(input.appVersion),
    read: fs.readFile(archivePath).pipe(
      Effect.mapError(
        (cause) =>
          new SshLaunchError({
            message: `Could not read the bundled P3 server package at ${archivePath}.`,
            stdout: "",
            cause,
          }),
      ),
    ),
  };
  return Option.some(source);
});

export const resolveExowattPrepareRemoteRunner = Effect.fn(
  "desktop/ssh/ExowattRemoteServerSource.prepareRemoteRunner",
)(function* (input: { readonly resourcesPath: string; readonly appVersion: string }) {
  const source = yield* resolveExowattRemoteServerSource(input);
  return Option.map(
    source,
    (value): SshPrepareRemoteRunner => makeExowattPrepareRemoteRunner(value),
  );
});
