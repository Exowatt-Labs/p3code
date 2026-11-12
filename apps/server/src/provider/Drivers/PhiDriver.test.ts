import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  type ManagedPolicySummary,
  type ModelSelection,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProviderModel,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkPiProviderStatus } from "@t3tools/provider-pi/server";
import {
  allowedPhiSelection,
  filterPhiModels,
  PHI_PROVIDER_FLAVOR,
  phiModelLimitKey,
  clampPhiThinkingLevel,
  selectPhiModels,
  withAllowedPhiModels,
  withPhiRecommendation,
} from "./PhiDriver.ts";

const encoder = new TextEncoder();

function phiProbeSpawner(version: string) {
  return ChildProcessSpawner.make((command) => {
    const versionProbe =
      ChildProcess.isStandardCommand(command) && command.args.includes("--version");
    const output = (value: string) => Stream.succeed(encoder.encode(value));
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(900_000_002),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(versionProbe ? 0 : 1)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: versionProbe ? output(`phi ${version}\n`) : Stream.empty,
        stderr: versionProbe ? Stream.empty : output("RPC startup failed"),
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });
}

const settings = { enabled: true, binaryPath: "phi", launchArgs: "", customModels: [] } as const;

const probe = (version: string) =>
  checkPiProviderStatus(settings, {}, undefined, PHI_PROVIDER_FLAVOR).pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, phiProbeSpawner(version)),
  );

describe("PhiDriver probe", () => {
  it.effect("accepts an Exowatt build of the minimum release", () =>
    Effect.gen(function* () {
      const snapshot = yield* probe("0.83.0-exo.56");
      assert.equal(snapshot.status, "ready");
      assert.equal(snapshot.version, "0.83.0-exo.56");
      assert.equal(snapshot.displayName, "Phi");
      assert.equal(snapshot.models[0]?.name, "Phi default");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects a Phi below the floor in Phi's own words", () =>
    Effect.gen(function* () {
      const snapshot = yield* probe("0.82.4-exo.9");
      assert.equal(snapshot.status, "error");
      assert.include(snapshot.message ?? "", "Phi 0.83.0 or newer");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("asks for an update below the recommended build", () =>
    Effect.gen(function* () {
      const { message: _message, ...ready } = yield* probe("0.83.0-exo.30");
      assert.include(withPhiRecommendation(ready).message ?? "", "0.83.0-exo.35");
      const current = { ...ready, version: "0.83.0-exo.35" };
      assert.isUndefined(withPhiRecommendation(current).message);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

const phiPolicy = (allowed: ReadonlyArray<string>): ManagedPolicySummary => ({
  organization: "Exowatt",
  lockedSettings: [],
  limits: {
    providers: {
      allowedDrivers: [ProviderDriverKind.make("phi")],
      // The organization's default model comes first.
      allowedModels: { [ProviderDriverKind.make("phi")]: allowed as [string, ...string[]] },
    },
  },
});

const model = (slug: string): ServerProviderModel => ({
  slug,
  name: slug,
  isCustom: false,
  capabilities: null,
});

describe("Phi model policy", () => {
  const listed = ["default", "exowatt/opus", "exowatt/sonnet", "other/kimi"].map(model);
  const policy = phiPolicy(["exowatt/sonnet", "exowatt/opus"]);
  const slugs = (models: ReadonlyArray<ServerProviderModel>) => models.map((entry) => entry.slug);
  const withPicker = (
    efforts: Record<string, string> | null,
    tiers?: ReadonlyArray<{ effort: string; models: ReadonlyArray<string> }>,
  ): ManagedPolicySummary => ({
    ...policy,
    limits: {
      providers: {
        ...policy.limits!.providers!,
        phiModelPicker: {
          efforts: ["low", "high"],
          models: [{ slug: "exowatt/opus", label: "Opus", vendor: "anthropic", efforts }],
          ...(tiers ? { tiers } : {}),
        },
      },
    },
  });

  it("offers only allowed models, and Phi's default only while it is an allowed one", () => {
    assert.deepEqual(slugs(filterPhiModels(listed, policy, "exowatt/opus")), [
      "default",
      "exowatt/opus",
      "exowatt/sonnet",
    ]);
    assert.deepEqual(slugs(filterPhiModels(listed, policy, "other/kimi")), [
      "exowatt/opus",
      "exowatt/sonnet",
    ]);
    // Without discovery P3 cannot tell what Phi's default is.
    assert.deepEqual(slugs(filterPhiModels(listed, policy, undefined)), [
      "exowatt/opus",
      "exowatt/sonnet",
    ]);
    assert.strictEqual(filterPhiModels(listed, undefined, undefined), listed);
    // A new simple picker re-probes like a new model list: sign-in changed Phi's effort levels.
    const keys = [
      policy,
      withPicker(null),
      withPicker({ high: "high" }),
      withPicker({ high: "high" }, [{ effort: "high", models: ["exowatt/opus"] }]),
    ].map(phiModelLimitKey);
    assert.equal(new Set(keys).size, 4);
    assert.equal(phiModelLimitKey(withPicker(null)), phiModelLimitKey(withPicker(null)));
    // Nothing Phi listed is allowed: the allowed models are offered as they are.
    const offered = filterPhiModels([model("default")], policy, undefined);
    assert.deepEqual(slugs(offered), ["exowatt/sonnet", "exowatt/opus"]);
    assert.equal(offered[0]?.subProvider, "exowatt");
  });

  it("marks Phi's default thinking level on the models that have it, with the simple picker", () => {
    const levels = (ids: ReadonlyArray<string>, defaultLevel?: string) => ({
      optionDescriptors: [
        {
          id: "thinkingLevel",
          label: "Thinking",
          type: "select" as const,
          options: ids.map((id) => ({
            id,
            label: id,
            ...(id === defaultLevel ? { isDefault: true } : {}),
          })),
        },
      ],
    });
    const found: ReadonlyArray<ServerProviderModel> = [
      model("default"),
      // Phi's own default model, which discovery marks, even outside the policy.
      { ...model("other/kimi"), capabilities: levels(["low", "high"], "high") },
      { ...model("exowatt/opus"), capabilities: levels(["low", "high", "max"]) },
      { ...model("exowatt/sonnet"), capabilities: levels(["low", "medium"]) },
    ];
    const defaults = (summary: ManagedPolicySummary) =>
      selectPhiModels(found, summary, "other/kimi").map((entry) => [
        entry.slug,
        (entry.capabilities?.optionDescriptors ?? []).flatMap((descriptor) =>
          descriptor.type === "select"
            ? descriptor.options.filter((option) => option.isDefault).map((option) => option.id)
            : [],
        ),
      ]);
    // Opus runs at Phi's level; Sonnet has no High and nothing above it, so Phi drops to Medium.
    assert.deepEqual(defaults(withPicker({ high: "high" })), [
      ["exowatt/opus", ["high"]],
      ["exowatt/sonnet", ["medium"]],
    ]);
    assert.deepEqual(defaults(policy), [
      ["exowatt/opus", []],
      ["exowatt/sonnet", []],
    ]);
  });

  it("clamps a thinking level the way Phi does", () => {
    const claude = ["off", "minimal", "low", "medium", "high", "max"];
    // Phi's default Extra High on a model without it runs at Max, the next level up.
    assert.equal(clampPhiThinkingLevel("xhigh", claude), "max");
    assert.equal(clampPhiThinkingLevel("high", claude), "high");
    assert.equal(clampPhiThinkingLevel("max", ["low", "medium", "high"]), "high");
    assert.equal(clampPhiThinkingLevel("minimal", ["low", "high"]), "low");
    assert.equal(clampPhiThinkingLevel("turbo", claude), undefined);
    assert.equal(clampPhiThinkingLevel("high", []), undefined);
  });

  it("runs a disallowed selection on the organization's default model", () => {
    const selection = (slug: string): ModelSelection => ({
      instanceId: ProviderInstanceId.make("phi"),
      model: slug,
    });
    assert.deepEqual(
      allowedPhiSelection(selection("exowatt/opus"), policy, undefined).model,
      "exowatt/opus",
    );
    assert.deepEqual(
      allowedPhiSelection(selection("other/kimi"), policy, undefined).model,
      "exowatt/sonnet",
    );
    assert.deepEqual(
      allowedPhiSelection(selection("default"), policy, "exowatt/opus").model,
      "default",
    );
    assert.deepEqual(
      allowedPhiSelection(selection("default"), policy, "other/kimi").model,
      "exowatt/sonnet",
    );
    assert.deepEqual(
      allowedPhiSelection(selection("default"), policy, undefined).model,
      "exowatt/sonnet",
    );
    assert.deepEqual(
      allowedPhiSelection(selection("other/kimi"), undefined, undefined).model,
      "other/kimi",
    );
  });

  it.effect("starts sessions and turns only on allowed models", () =>
    Effect.gen(function* () {
      const seen: Array<string> = [];
      const runtime = {
        instanceId: ProviderInstanceId.make("phi"),
        get providerSession() {
          return "live-session";
        },
        startTurn: (input: { readonly modelSelection: ModelSelection }) =>
          Effect.sync(() => void seen.push(`turn:${input.modelSelection.model}`)),
        setModelSelection: (selection: ModelSelection) =>
          Effect.sync(() => void seen.push(`set:${selection.model}`)),
      } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
      const adapter = {
        openSession: (input: { readonly modelSelection: ModelSelection }) =>
          Effect.sync(() => {
            seen.push(`open:${input.modelSelection.model}`);
            return runtime;
          }),
      } as unknown as ProviderAdapter.ProviderAdapterV2["Service"];
      const guarded = withAllowedPhiModels(adapter, (selection) =>
        allowedPhiSelection(selection, policy, undefined),
      );
      const disallowed = { instanceId: ProviderInstanceId.make("phi"), model: "other/kimi" };
      const session = yield* guarded
        .openSession({ modelSelection: disallowed } as never)
        .pipe(Effect.scoped);
      yield* session.startTurn({ modelSelection: disallowed } as never);
      yield* session.setModelSelection!({ ...disallowed, model: "exowatt/opus" });
      assert.deepEqual(seen, ["open:exowatt/sonnet", "turn:exowatt/sonnet", "set:exowatt/opus"]);
      assert.equal(session.providerSession as unknown, "live-session");
    }),
  );

  it.effect("filters the models a probe found", () =>
    Effect.gen(function* () {
      const snapshot = yield* checkPiProviderStatus(settings, {}, undefined, {
        ...PHI_PROVIDER_FLAVOR,
        selectModels: (models, context) => filterPhiModels(models, policy, context.activeModel),
      }).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          phiProbeSpawner("0.83.0-exo.56"),
        ),
      );
      // Discovery failed, so Phi's default is unknown and the allowed models are offered.
      assert.deepEqual(slugs(snapshot.models), ["exowatt/sonnet", "exowatt/opus"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
