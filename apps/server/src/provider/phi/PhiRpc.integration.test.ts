import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import { makePhiRpcConnection, phiRecordField } from "./PhiRpc.ts";

describe("PhiRpc real binary", () => {
  it.effect.skipIf(process.env.P3_RUN_PHI_SMOKE !== "1")(
    "talks to Phi 0.83.0 through native JSONL RPC",
    () =>
      Effect.gen(function* () {
        const rpc = yield* makePhiRpcConnection({
          command: process.env.P3_PHI_BINARY || "phi",
          args: ["--mode", "rpc", "--no-session"],
          cwd: process.cwd(),
          env: process.env,
        });
        const state = yield* rpc.request({ type: "get_state" });
        const models = yield* rpc.request({ type: "get_available_models" });
        yield* rpc.terminate;
        expect(phiRecordField(state, "isStreaming")).toBe(false);
        const modelEntries = phiRecordField(models, "models");
        expect(Array.isArray(modelEntries)).toBe(true);
        expect((modelEntries as ReadonlyArray<unknown>).length).toBeGreaterThan(0);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), TestClock.withLive),
  );
});
