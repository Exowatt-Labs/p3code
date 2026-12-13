// exowatt: Phi can change its live agent model between tool calls. A picker change during a running
// turn is applied to the live session before the thread persists it; a rejected change persists
// nothing and leaves the turn running.
import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";

import { Story, Thread } from "../Story.ts";

describe("Spec: exowatt live Phi model picker", () => {
  it.effect("applies a Phi model change to the running session before persisting it", () => {
    const phi = ProviderInstanceId.make("phi");
    const applied: Array<string> = [];
    const story = Story.make({
      name: "phi-live-model",
      defaultModel: { instanceId: phi, model: "model-a" },
      providers: {
        phi: {
          driver: "phi",
          planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
          setModelSelection: (selection) =>
            Effect.suspend(() => {
              applied.push(selection.model);
              return selection.model === "rejected-model"
                ? Effect.fail(
                    new ProviderAdapter.ProviderAdapterProtocolError({
                      driver: ProviderDriverKind.make("phi"),
                      detail: "simulated model rejection",
                    }),
                  )
                : Effect.void;
            }),
        },
      },
    });
    const t = Thread.ref("phi-live-model");
    return story(
      Story.runningTurn(t, "first"),
      Story.when(Thread.setModel(t, { instanceId: phi, model: "model-b" })),
      Story.call(story.providers.phi.applyModelSelection, { threadId: t, model: "model-b" }),
      Story.succeed(story.providers.phi.applyModelSelection),
      Story.projection(t, (p) => {
        assert.deepEqual(applied, ["model-b"]);
        assert.equal(p.thread.modelSelection.model, "model-b");
        assert.equal(p.runs[0]?.status, "running");
      }),
      Story.when(Thread.setModel(t, { instanceId: phi, model: "rejected-model" })),
      Story.rejected("OrchestratorDispatchError", /simulated model rejection|ProtocolError/),
      Story.projection(t, (p) => {
        assert.deepEqual(applied, ["model-b", "rejected-model"]);
        assert.equal(p.thread.modelSelection.model, "model-b");
        assert.equal(p.runs[0]?.status, "running");
      }),
    );
  });
});
