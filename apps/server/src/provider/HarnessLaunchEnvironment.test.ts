import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as HarnessLaunchEnvironment from "./HarnessLaunchEnvironment.ts";

describe("HarnessLaunchEnvironment", () => {
  it.effect("uses the captured login environment with launch overlays winning", () =>
    Effect.gen(function* () {
      const environment = yield* HarnessLaunchEnvironment.HarnessLaunchEnvironment;

      assert.deepEqual(environment.forChild({ SHARED: "p3", P3_PHI_MCP_ENDPOINT: "local" }), {
        LOGIN_ONLY: "captured",
        SHARED: "p3",
        P3_PHI_MCP_ENDPOINT: "local",
      });
    }).pipe(
      Effect.provide(
        HarnessLaunchEnvironment.layerTest(
          { LOGIN_ONLY: "captured", SHARED: "login" },
          { FALLBACK_ONLY: "process" },
        ),
      ),
    ),
  );

  it.effect("falls back to the server process environment when no capture is available", () =>
    Effect.gen(function* () {
      const environment = yield* HarnessLaunchEnvironment.HarnessLaunchEnvironment;
      assert.deepEqual(environment.forChild(), { FALLBACK_ONLY: "process" });
    }).pipe(
      Effect.provide(HarnessLaunchEnvironment.layerTest(undefined, { FALLBACK_ONLY: "process" })),
    ),
  );

  it.effect("does not forward process-control variables from the desktop capture", () =>
    Effect.gen(function* () {
      const environment = yield* HarnessLaunchEnvironment.HarnessLaunchEnvironment;
      const child = environment.forChild();

      for (const name of HarnessLaunchEnvironment.HARNESS_ENVIRONMENT_DENYLIST) {
        assert.notProperty(child, name);
      }
      assert.equal(child.SAFE_VARIABLE, "kept");
    }).pipe(
      Effect.provide(
        HarnessLaunchEnvironment.layerTest({
          SAFE_VARIABLE: "kept",
          ELECTRON_RUN_AS_NODE: "1",
          NODE_OPTIONS: "--require bad.js",
          NODE_CHANNEL_FD: "4",
          ORIGINAL_XDG_CURRENT_DESKTOP: "electron",
        }),
      ),
    ),
  );
});
