import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { beforeEach, vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopPhonon from "./DesktopPhonon.ts";
import { resolvePhononTempDir } from "./DesktopPhonon.ts";

// Exowatt: the temp dir must be per `userData` profile (review finding
// 3c33c22c013d), not shared across Dev/production, which could otherwise
// delete each other's in-flight PCM file on first transcription.

const native = vi.hoisted(() => ({
  getPath: vi.fn((name: string) => `/users/fake/${name}`),
}));
vi.mock("electron", () => ({
  app: { getPath: native.getPath },
  net: { fetch: vi.fn() },
}));

const dictationCalls = vi.hoisted(() => [] as Array<{ readonly tempDir: string }>);
vi.mock("./PhononDictation.ts", () => ({
  resolvePhononAvailability: () => ({ available: true }),
  PhononDictation: class {
    constructor(input: { readonly tempDir: string }) {
      dictationCalls.push({ tempDir: input.tempDir });
    }
    getStatus() {
      return Promise.resolve({ state: "not-downloaded", totalBytes: 0 });
    }
    dispose() {}
  },
}));

const environmentInput = {
  dirname: "/repo/apps/desktop/dist-electron",
  homeDirectory: "/Users/alice",
  platform: "darwin",
  processArch: "arm64",
  appVersion: "0.0.1",
  appPath: "/Applications/P3 Code.app/Contents/Resources/app.asar",
  isPackaged: false,
  resourcesPath: "/Applications/P3 Code.app/Contents/Resources",
  runningUnderArm64Translation: false,
} satisfies DesktopEnvironment.MakeDesktopEnvironmentInput;

const environmentLayer = DesktopEnvironment.layer(environmentInput).pipe(
  Layer.provide(
    Layer.mergeAll(NodeServices.layer, NodePath.layerPosix, DesktopConfig.layerTest({})),
  ),
);

beforeEach(() => {
  vi.clearAllMocks();
  dictationCalls.length = 0;
});

it("computes a dedicated phonon-tmp dir under any userData path", () => {
  assert.equal(
    resolvePhononTempDir("/Users/alice/Library/Application Support/P3 Code"),
    ["/Users/alice/Library/Application Support/P3 Code", "phonon-tmp"].join("/"),
  );
  assert.notEqual(
    resolvePhononTempDir("/Users/alice/Library/Application Support/P3 Code (Dev)"),
    resolvePhononTempDir("/Users/alice/Library/Application Support/P3 Code"),
  );
});

it.effect(
  "builds the helper's temp dir from this profile's userData, not a dir shared across profiles",
  () =>
    Effect.gen(function* () {
      native.getPath.mockImplementation((name: string) =>
        name === "userData"
          ? "/Users/alice/Library/Application Support/P3 Code (Dev)"
          : `/other/${name}`,
      );
      yield* Effect.flatMap(DesktopPhonon.DesktopPhonon, (phonon) => phonon.getStatus).pipe(
        Effect.provide(DesktopPhonon.layer),
      );

      assert.equal(dictationCalls.length, 1);
      assert.equal(
        dictationCalls[0]!.tempDir,
        "/Users/alice/Library/Application Support/P3 Code (Dev)/phonon-tmp",
      );
    }).pipe(Effect.provide(environmentLayer)),
);
