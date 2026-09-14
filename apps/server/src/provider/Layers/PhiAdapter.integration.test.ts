import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { PhiSettings, ProviderDriverKind, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../config.ts";
import * as HarnessLaunchEnvironment from "../HarnessLaunchEnvironment.ts";
import { makePhiAdapter } from "./PhiAdapter.ts";

const decodePhiSettings = Schema.decodeSync(PhiSettings);
const testLayer = Layer.mergeAll(
  ServerConfig.layerTest(process.cwd(), {
    prefix: "p3-phi-live-adapter-test",
  }),
  HarnessLaunchEnvironment.layerTest(undefined),
).pipe(Layer.provideMerge(NodeServices.layer));

describe("PhiAdapter real binary", () => {
  it.effect.skipIf(process.env.P3_RUN_PHI_LIVE_TURN !== "1")(
    "completes a basic turn through Phi 0.83.0",
    () =>
      Effect.gen(function* () {
        const adapter = yield* makePhiAdapter(decodePhiSettings({}));
        const completed = yield* Deferred.make<void>();
        const text: string[] = [];
        const usage: unknown[] = [];
        yield* Stream.runForEach(adapter.streamEvents, (event) => {
          if (event.type === "content.delta") text.push(event.payload.delta);
          if (event.type === "thread.token-usage.updated") usage.push(event.payload.usage);
          if (event.type === "turn.completed") return Deferred.succeed(completed, undefined);
          return Effect.void;
        }).pipe(Effect.forkChild);
        yield* Effect.yieldNow;

        const threadId = ThreadId.make("phi-live-adapter-test");
        yield* adapter.startSession({
          threadId,
          provider: ProviderDriverKind.make("phi"),
          cwd: process.cwd(),
          runtimeMode: "approval-required",
          modelSelection: {
            instanceId: ProviderInstanceId.make("phi"),
            model: "default",
          },
        });
        yield* adapter.sendTurn({
          threadId,
          input: "Reply exactly P3_PHI_OK. Do not use any tools.",
        });
        yield* Deferred.await(completed).pipe(Effect.timeout("90 seconds"));
        assert.match(text.join(""), /P3_PHI_OK/);
        // Exowatt: the real Phi reports usage on every assistant message, with
        // a cache split and the model's context window as the ceiling.
        assert.ok(usage.length >= 1, "expected a thread.token-usage.updated event");
        const last = usage.at(-1) as Record<string, unknown>;
        assert.ok(typeof last.usedTokens === "number" && last.usedTokens > 0);
        assert.ok(typeof last.lastCachedInputTokens === "number");
        assert.ok(typeof last.lastCacheWriteTokens === "number");
        assert.ok(typeof last.maxTokens === "number" && last.maxTokens > 0, "contextWindow");
        assert.ok(typeof last.requestedModel === "string");
        yield* adapter.stopAll();
      }).pipe(Effect.scoped, Effect.provide(testLayer), TestClock.withLive),
  );
});
