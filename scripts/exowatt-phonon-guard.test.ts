// @effect-diagnostics nodeBuiltinImport:off - this guard reads repository files synchronously.
// exowatt-phonon-guard (repository half): the Phonon-2 speech engine is three pieces that an
// upstream merge can drop independently. The server half,
// apps/server/src/speech/exowatt/phonon/exowatt-phonon-guard.test.ts, proves the engine is
// wired into SpeechService. See docs/internals/exowatt-delta.md before deleting either.
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

import { assert, it } from "@effect/vitest";

const read = (path: string) =>
  NodeFS.readFileSync(NodeURL.fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");

it("keeps the Phonon-2 helper, its server engine and its desktop bundling", () => {
  assert.include(read("native/phonon-helper/Package.swift"), "p3-phonon-helper");
  assert.include(
    read("apps/server/src/speech/exowatt/phonon/catalog.ts"),
    'engine: "phonon-coreml"',
  );
  assert.include(read("apps/server/src/speech/SpeechService.ts"), "makeExowattSpeechCatalog");
  assert.include(read("apps/server/src/server.ts"), "PhononModelStore.layer");
  const build = read("scripts/build-desktop-artifact.ts");
  assert.include(build, "MAC_PHONON_HELPER_EXTRA_RESOURCES : []");
  assert.include(build, "yield* stagePhononHelper(");
  assert.include(
    read("apps/desktop/src/backend/DesktopBackendConfiguration.ts"),
    "[PHONON_HELPER_PATH_ENV]: resolveDesktopPhononHelperPath(environment)",
  );
});
