import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { PhiSettings, ProviderDriverKind } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";
import { ChildProcessSpawner } from "effect/unstable/process";

import {
  makeProviderMaintenanceCapabilities,
  ProviderVersionCache,
} from "../providerMaintenance.ts";
import {
  checkPhiProviderStatus,
  MINIMUM_PHI_VERSION,
  RECOMMENDED_PHI_VERSION,
  selfUpdatePhi,
  type PhiSelfUpdateOptions,
} from "./PhiProvider.ts";

const decodePhiSettings = Schema.decodeSync(PhiSettings);
const encoder = new TextEncoder();
const FEED_URL = "https://forca.example/downloads/versions.json";
const OLD_VERSION = "0.83.0-exo.32";
const NEW_VERSION = "0.83.0-exo.38";

const phiUpdateCapabilities = makeProviderMaintenanceCapabilities({
  provider: ProviderDriverKind.make("phi"),
  packageName: FEED_URL,
  updateExecutable: "phi",
  updateArgs: ["update", "--self"],
  updateLockKey: "phi",
});

interface FakeCommandResult {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly code?: number;
}

function fakeHandle(result: FakeCommandResult) {
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(result.code ?? 0)),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: Stream.make(encoder.encode(result.stdout ?? "")),
    stderr: Stream.make(encoder.encode(result.stderr ?? "")),
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
}

/**
 * A `phi` that reports OLD_VERSION until `phi update --self` runs, then
 * NEW_VERSION. Records every spawn so tests can assert what ran.
 */
function makeFakePhi(options?: {
  readonly updateResult?: FakeCommandResult;
  readonly versionAfterUpdate?: string;
}) {
  const spawned: Array<ReadonlyArray<string>> = [];
  let version = OLD_VERSION;
  const spawner = ChildProcessSpawner.make((command) => {
    const child = command as unknown as {
      readonly command: string;
      readonly args: ReadonlyArray<string>;
    };
    spawned.push([child.command, ...child.args]);
    if (child.args[0] === "--version") {
      return Effect.succeed(fakeHandle({ stdout: `${version}\n` }));
    }
    if (child.args[0] === "update") {
      const result = options?.updateResult ?? { stdout: "phi updated\n", code: 0 };
      if ((result.code ?? 0) === 0) {
        version = options?.versionAfterUpdate ?? NEW_VERSION;
      }
      return Effect.succeed(fakeHandle(result));
    }
    return Effect.succeed(fakeHandle({ stderr: "unexpected spawn in test\n", code: 1 }));
  });
  return {
    spawned,
    layer: Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
    updateRuns: () => spawned.filter((args) => args[1] === "update").length,
  };
}

function feedPublishing(latest: string | null): HttpClient.HttpClient {
  return HttpClient.make((request) =>
    latest === null
      ? Effect.succeed(HttpClientResponse.fromWeb(request, new Response("nope", { status: 503 })))
      : Effect.succeed(
          HttpClientResponse.fromWeb(request, Response.json({ latest: { version: latest } })),
        ),
  );
}

function selfUpdateOptions(latest: string | null): PhiSelfUpdateOptions {
  return {
    maintenanceCapabilities: phiUpdateCapabilities,
    httpClient: feedPublishing(latest),
    attemptedVersions: new Set<string>(),
  };
}

const withServices = <A, E>(
  effect: Effect.Effect<A, E, ChildProcessSpawner.ChildProcessSpawner>,
  fake: ReturnType<typeof makeFakePhi>,
) =>
  effect.pipe(
    Effect.provideService(ProviderVersionCache, new Map()),
    // The fake spawner must win over NodeServices' real one.
    Effect.provide(Layer.mergeAll(NodeServices.layer, fake.layer)),
  );

describe("PhiProvider self-update (exowatt)", () => {
  it.effect("runs phi update --self when the feed can satisfy the recommended version", () =>
    Effect.gen(function* () {
      const fake = makeFakePhi();
      const options = selfUpdateOptions(NEW_VERSION);
      const outcome = yield* withServices(
        selfUpdatePhi(decodePhiSettings({}), {}, OLD_VERSION, options),
        fake,
      );
      assert.deepStrictEqual(outcome, { kind: "updated", from: OLD_VERSION, to: NEW_VERSION });
      assert.deepStrictEqual(fake.spawned, [
        ["phi", "update", "--self"],
        ["phi", "--version"],
      ]);
      assert.isTrue(options.attemptedVersions.has(OLD_VERSION));
    }),
  );

  it.effect("updates the configured binary rather than whatever `phi` is on PATH", () =>
    Effect.gen(function* () {
      const fake = makeFakePhi();
      const outcome = yield* withServices(
        selfUpdatePhi(
          decodePhiSettings({ binaryPath: "/opt/phi/bin/phi" }),
          {},
          OLD_VERSION,
          selfUpdateOptions(NEW_VERSION),
        ),
        fake,
      );
      assert.equal(outcome.kind, "updated");
      assert.deepStrictEqual(fake.spawned[0], ["/opt/phi/bin/phi", "update", "--self"]);
    }),
  );

  it.effect(
    "does nothing when the feed only publishes something below the recommended version",
    () =>
      Effect.gen(function* () {
        const fake = makeFakePhi();
        const outcome = yield* withServices(
          selfUpdatePhi(decodePhiSettings({}), {}, OLD_VERSION, selfUpdateOptions("0.83.0-exo.33")),
          fake,
        );
        assert.equal(outcome.kind, "skipped");
        assert.match(
          outcome.kind === "skipped" ? outcome.reason : "",
          /feed only publishes v0\.83\.0-exo\.33/,
        );
        assert.equal(fake.updateRuns(), 0);
      }),
  );

  it.effect("does nothing when the feed is unreachable", () =>
    Effect.gen(function* () {
      const fake = makeFakePhi();
      const outcome = yield* withServices(
        selfUpdatePhi(decodePhiSettings({}), {}, OLD_VERSION, selfUpdateOptions(null)),
        fake,
      );
      assert.equal(outcome.kind, "skipped");
      assert.match(outcome.kind === "skipped" ? outcome.reason : "", /could not be reached/);
      assert.equal(fake.updateRuns(), 0);
    }),
  );

  it.effect("tries once per installed version, so a broken updater never loops", () =>
    Effect.gen(function* () {
      const fake = makeFakePhi({ updateResult: { stderr: "installer: no space left\n", code: 7 } });
      const options = selfUpdateOptions(NEW_VERSION);
      const first = yield* withServices(
        selfUpdatePhi(decodePhiSettings({}), {}, OLD_VERSION, options),
        fake,
      );
      assert.equal(first.kind, "skipped");
      assert.match(
        first.kind === "skipped" ? first.reason : "",
        /exited with code 7: installer: no space left/,
      );
      const second = yield* withServices(
        selfUpdatePhi(decodePhiSettings({}), {}, OLD_VERSION, options),
        fake,
      );
      assert.equal(second.kind, "skipped");
      assert.match(second.kind === "skipped" ? second.reason : "", /already ran/);
      assert.equal(fake.updateRuns(), 1);
    }),
  );

  it.effect("reports an update that finished without changing the version", () =>
    Effect.gen(function* () {
      const fake = makeFakePhi({ versionAfterUpdate: OLD_VERSION });
      const outcome = yield* withServices(
        selfUpdatePhi(decodePhiSettings({}), {}, OLD_VERSION, selfUpdateOptions(NEW_VERSION)),
        fake,
      );
      assert.equal(outcome.kind, "skipped");
      assert.match(
        outcome.kind === "skipped" ? outcome.reason : "",
        /still reports v0\.83\.0-exo\.32/,
      );
    }),
  );

  it.effect("probe: a Phi below the floor that cannot be updated is an error that says why", () =>
    Effect.gen(function* () {
      // 0.82.0 is below MINIMUM_PHI_VERSION; the update is skipped because the
      // feed is down, so the probe must fall through to the plain error.
      const fake = makeFakePhi();
      const settings = decodePhiSettings({});
      const spawner = ChildProcessSpawner.make((command) => {
        const child = command as unknown as { readonly args: ReadonlyArray<string> };
        fake.spawned.push(["phi", ...child.args]);
        return Effect.succeed(
          fakeHandle(child.args[0] === "--version" ? { stdout: "0.82.0\n" } : { code: 1 }),
        );
      });
      const snapshot = yield* checkPhiProviderStatus(settings, {}, process.cwd(), {
        maintenanceCapabilities: phiUpdateCapabilities,
        httpClient: feedPublishing(null),
        attemptedVersions: new Set<string>(),
      }).pipe(
        Effect.provideService(ProviderVersionCache, new Map()),
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
          ),
        ),
      );
      assert.equal(snapshot.status, "error");
      assert.equal(snapshot.version, "0.82.0");
      assert.equal(
        snapshot.message,
        `Phi v0.82.0 is too old. Upgrade to v${MINIMUM_PHI_VERSION} or newer. Automatic \`phi update --self\` was skipped: the Phi versions feed could not be reached.`,
      );
      assert.equal(fake.updateRuns(), 0);
    }),
  );

  it("pins the recommended version the probe updates to", () => {
    assert.equal(RECOMMENDED_PHI_VERSION, "0.83.0-exo.35");
  });
});
