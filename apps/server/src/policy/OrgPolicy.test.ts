import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  type ManagedPolicyDocument,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { BUILT_IN_ORG_POLICY, type OrgProviderPolicy } from "../orgSignIn/OrgSignInController.ts";
import * as ManagedPolicy from "./ManagedPolicy.ts";
import { disallowedDriverReason } from "./managedProviders.ts";
import * as OrgPolicy from "./OrgPolicy.ts";

const phi = ProviderDriverKind.make("phi");
const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");
const cursor = ProviderDriverKind.make("cursor");

const cloud = (policy: Partial<OrgProviderPolicy>): OrgProviderPolicy => ({
  ...BUILT_IN_ORG_POLICY,
  ...policy,
});

const machinePolicy = (document?: ManagedPolicyDocument) =>
  ManagedPolicy.fromDocument("/test/policy.json", document);

const compose = (machine: ManagedPolicy.ManagedPolicy["Service"], policy: OrgProviderPolicy) =>
  OrgPolicy.composeManagedPolicy(machine, { organization: "Exowatt", policy }, "darwin");

it.effect("leaves the machine policy alone when sign-in is off", () =>
  Effect.gen(function* () {
    const machine = yield* machinePolicy();
    const effective = OrgPolicy.composeManagedPolicy(machine, undefined, "darwin");
    assert.isUndefined(effective.summary);
    assert.strictEqual(effective.providers, machine.providers);
  }),
);

it.effect("allows only Phi by default and says who to ask", () =>
  Effect.gen(function* () {
    const effective = compose(yield* machinePolicy(), BUILT_IN_ORG_POLICY);
    assert.deepEqual(effective.summary, {
      organization: "Exowatt",
      lockedSettings: [],
      limits: { providers: { allowedDrivers: [phi], orgAllowedDrivers: [phi] } },
    });
    assert.isTrue(effective.providers.isDriverAllowed(phi));
    assert.isFalse(effective.providers.isDriverAllowed(claude));
    assert.equal(
      disallowedDriverReason(effective.summary, claude),
      "Exowatt hasn't enabled Claude in P3 Code. Ask a P3 Cloud admin.",
    );
    assert.isUndefined(disallowedDriverReason(effective.summary, phi));
  }),
);

it.effect("turns on what the cloud policy allows, Phi always, unknown ids ignored", () =>
  Effect.gen(function* () {
    const effective = compose(
      yield* machinePolicy(),
      cloud({
        providers: ["claudeAgent", "notAProvider", "claudeAgent"],
        phiModels: ["exowatt/opus", "exowatt/sonnet"],
        defaultModel: "exowatt/sonnet",
      }),
    );
    assert.deepEqual(effective.summary?.limits?.providers, {
      allowedDrivers: [phi, claude],
      // The default first: a disallowed selection falls back to it.
      allowedModels: { [phi]: ["exowatt/sonnet", "exowatt/opus"] },
      orgAllowedDrivers: [phi, claude],
    });
    const settings = effective.providers.applyLimits({
      ...DEFAULT_SERVER_SETTINGS,
      defaultModelSelection: { instanceId: ProviderInstanceId.make("phi"), model: "other/kimi" },
      reviewGuideModelSelection: { instanceId: ProviderInstanceId.make("phi"), model: "default" },
    });
    assert.equal(settings.defaultModelSelection?.model, "exowatt/sonnet");
    // Phi's own default is the Phi driver's to check.
    assert.equal(settings.reviewGuideModelSelection?.model, "default");
  }),
);

it.effect("offers the simple picker with the models both policies allow", () =>
  Effect.gen(function* () {
    const tiers = { low: "low", medium: "medium", high: "high", max: "max" };
    const opus = { slug: "exowatt/opus", label: "Opus", vendor: "anthropic", efforts: tiers };
    const kimi = { slug: "other/kimi", label: "Kimi", vendor: null, efforts: null };
    const efforts = ["low", "medium", "high", "max"];
    const everyTier = (models: ReadonlyArray<string>) =>
      efforts.map((effort) => ({ effort, models }));
    // A sign-in stored before tiers: every model under each effort.
    const modelPicker = { efforts, models: [opus, kimi] };
    const signedIn = compose(yield* machinePolicy(), cloud({ modelPicker }));
    assert.deepEqual(signedIn.summary?.limits?.providers?.phiModelPicker, {
      ...modelPicker,
      tiers: everyTier(["exowatt/opus", "other/kimi"]),
    });
    // The machine policy narrows the list like it narrows the models.
    const onlyOpus = yield* machinePolicy({
      schemaVersion: 1,
      organization: "Example Corp",
      limits: { providers: { allowedModels: { [phi]: ["exowatt/opus"] } } },
    });
    const narrowed = compose(onlyOpus, cloud({ modelPicker }));
    assert.deepEqual(narrowed.summary?.limits?.providers?.phiModelPicker, {
      ...modelPicker,
      models: [opus],
      tiers: everyTier(["exowatt/opus"]),
    });
    // The organization's tiers keep their order; a tier it leaves empty goes.
    const tiered = compose(
      onlyOpus,
      cloud({
        modelPicker: {
          efforts: ["max", "high"],
          models: [opus, kimi],
          tiers: [
            { effort: "max", models: ["other/kimi"] },
            { effort: "high", models: ["other/kimi", "exowatt/opus"] },
          ],
        },
      }),
    );
    assert.deepEqual(tiered.summary?.limits?.providers?.phiModelPicker, {
      efforts: ["high"],
      models: [opus],
      tiers: [{ effort: "high", models: ["exowatt/opus"] }],
    });
    // None left: the regular picker.
    const none = compose(
      yield* machinePolicy({
        schemaVersion: 1,
        organization: "Example Corp",
        limits: { providers: { allowedModels: { [phi]: ["exowatt/haiku"] } } },
      }),
      cloud({ modelPicker }),
    );
    assert.notProperty(none.summary?.limits?.providers, "phiModelPicker");
  }),
);

it.effect("offers the default efforts of the models both policies allow", () =>
  Effect.gen(function* () {
    const defaultEfforts = { "exowatt/opus": "high", "other/kimi": "max" };
    const signedIn = compose(yield* machinePolicy(), cloud({ defaultEfforts }));
    assert.deepEqual(signedIn.summary?.limits?.providers?.phiDefaultEfforts, defaultEfforts);
    const onlyOpus = yield* machinePolicy({
      schemaVersion: 1,
      organization: "Example Corp",
      limits: { providers: { allowedModels: { [phi]: ["exowatt/opus"] } } },
    });
    assert.deepEqual(
      compose(onlyOpus, cloud({ defaultEfforts })).summary?.limits?.providers?.phiDefaultEfforts,
      { "exowatt/opus": "high" },
    );
    const none = compose(onlyOpus, cloud({ defaultEfforts: { "other/kimi": "max" } }));
    assert.notProperty(none.summary?.limits?.providers, "phiDefaultEfforts");
  }),
);

it.effect("features only the models both policies allow, in the organization's order", () =>
  Effect.gen(function* () {
    const phiFeatured = ["other/kimi", "exowatt/opus"] as const;
    const signedIn = compose(yield* machinePolicy(), cloud({ phiFeatured }));
    assert.deepEqual(signedIn.summary?.limits?.providers?.phiFeaturedModels, phiFeatured);
    const onlyOpus = yield* machinePolicy({
      schemaVersion: 1,
      organization: "Example Corp",
      limits: { providers: { allowedModels: { [phi]: ["exowatt/opus"] } } },
    });
    assert.deepEqual(
      compose(onlyOpus, cloud({ phiFeatured })).summary?.limits?.providers?.phiFeaturedModels,
      ["exowatt/opus"],
    );
    const none = compose(onlyOpus, cloud({ phiFeatured: ["other/kimi"] }));
    assert.notProperty(none.summary?.limits?.providers, "phiFeaturedModels");
  }),
);

it.effect("intersects with the machine policy, which keeps its own wording and pins", () =>
  Effect.gen(function* () {
    const machine = yield* machinePolicy({
      schemaVersion: 1,
      organization: "Example Corp",
      limits: {
        providers: {
          allowedDrivers: [claude, cursor, phi],
          allowedModels: { [phi]: ["exowatt/opus", "exowatt/haiku"] },
          instances: { [claude]: { locked: true, binaryPath: "/opt/claude" } },
        },
      },
    });
    const effective = compose(
      machine,
      cloud({
        providers: ["phi", "claudeAgent", "codex"],
        phiModels: ["exowatt/sonnet", "exowatt/opus"],
      }),
    );
    const providers = effective.summary?.limits?.providers;
    assert.deepEqual(providers?.allowedDrivers, [claude, phi]);
    assert.deepEqual(providers?.allowedModels, { [phi]: ["exowatt/opus"] });
    assert.deepEqual(providers?.lockedInstanceFields, { [claude]: ["config.binaryPath"] });
    assert.equal(effective.summary?.organization, "Example Corp");
    // Codex: the machine allows it not; Cursor: the organization does not.
    assert.equal(
      disallowedDriverReason(effective.summary, codex),
      "Example Corp's policy does not allow the Codex provider.",
    );
    assert.equal(
      disallowedDriverReason(effective.summary, cursor),
      "Example Corp hasn't enabled Cursor in P3 Code. Ask a P3 Cloud admin.",
    );
    // Pins still apply.
    const settings = effective.providers.applyLimits(DEFAULT_SERVER_SETTINGS);
    assert.deepEqual(settings.providerInstances[ProviderInstanceId.make("claudeAgent")]?.config, {
      binaryPath: "/opt/claude",
    });
  }),
);

it.effect("lets the machine policy win when the two share nothing", () =>
  Effect.gen(function* () {
    const machine = yield* machinePolicy({
      schemaVersion: 1,
      organization: "Example Corp",
      limits: {
        providers: {
          allowedDrivers: [claude],
          allowedModels: { [phi]: ["exowatt/haiku"] },
        },
      },
    });
    const effective = compose(machine, cloud({ phiModels: ["exowatt/opus"] }));
    assert.deepEqual(effective.summary?.limits?.providers?.allowedDrivers, [claude]);
    assert.deepEqual(effective.summary?.limits?.providers?.allowedModels, {
      [phi]: ["exowatt/haiku"],
    });
  }),
);

it.effect("changes live, ignores a repeat, and does nothing while sign-in is off", () =>
  Effect.gen(function* () {
    const machine = yield* machinePolicy();
    const org = yield* OrgPolicy.make({
      machine,
      organization: "Exowatt",
      connectUrl: "https://p3cloud.example",
      stored: null,
    });
    const first = org.current();
    assert.deepEqual(first.summary?.limits?.providers?.allowedDrivers, [phi]);
    const withClaude = cloud({ providers: ["phi", "claudeAgent"] });
    yield* org.set(withClaude);
    const second = org.current();
    assert.deepEqual(second.summary?.limits?.providers?.allowedDrivers, [phi, claude]);
    yield* org.set({ ...withClaude });
    assert.strictEqual(org.current(), second);
    // The stream starts with the value in force.
    const [latest] = yield* org.changes.pipe(Stream.take(1), Stream.runCollect);
    assert.strictEqual(latest, second);
    yield* org.set(null);
    assert.deepEqual(org.current().summary?.limits?.providers?.allowedDrivers, [phi]);

    const off = yield* OrgPolicy.make({
      machine,
      organization: "Exowatt",
      connectUrl: null,
      stored: withClaude,
    });
    assert.isUndefined(off.current().summary);
    yield* off.set(withClaude);
    assert.isUndefined(off.current().summary);
  }),
);
