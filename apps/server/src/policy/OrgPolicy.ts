/**
 * OrgPolicy - exowatt: the organization's P3 Cloud provider and model policy (the built-in
 * Phi-only default until one arrives), laid over the machine policy and changed live by sign-in.
 * @module OrgPolicy
 */
import { type ManagedPolicySummary, ProviderDriverKind } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import {
  BUILT_IN_ORG_POLICY,
  BUILT_IN_ORG_SIGN_IN,
  ORG_SIGN_IN_SECRET,
  type OrgProviderPolicy,
  resolveOrgSignInServer,
  sameOrgPolicy,
  storedOrgPolicy,
} from "../orgSignIn/OrgSignInController.ts";
import {
  restrictDefaultEfforts,
  restrictFeaturedModels,
  restrictModelPicker,
} from "../orgSignIn/orgSignInMachine.ts";
import * as ManagedPolicy from "./ManagedPolicy.ts";
import * as ManagedProviders from "./managedProviders.ts";

/** The provider overlay and client summary that apply now. */
export interface EffectiveManagedPolicy {
  readonly providers: ManagedProviders.ManagedProviders;
  readonly summary: ManagedPolicySummary | undefined;
}

export class OrgPolicy extends Context.Service<
  OrgPolicy,
  {
    /** The machine policy with the organization's laid over it. */
    readonly current: () => EffectiveManagedPolicy;
    /** The current value, then every change. */
    readonly changes: Stream.Stream<EffectiveManagedPolicy>;
    /** Sign-in reports the cloud policy; `null` reverts to the built-in default. */
    readonly set: (policy: OrgProviderPolicy | null) => Effect.Effect<void>;
  }
>()("t3/policy/OrgPolicy") {}

const PHI = ProviderDriverKind.make("phi");

type NonEmpty<A> = readonly [A, ...A[]];
const nonEmpty = <A>(values: ReadonlyArray<A>): NonEmpty<A> | undefined =>
  values.length === 0 ? undefined : (values as NonEmpty<A>);

/**
 * The machine policy with the organization's laid over it: drivers both allow (Phi always, as far
 * as the organization goes) and Phi models both allow, the organization's default model first so
 * a disallowed selection falls back to it. Where the two share nothing, the machine policy wins.
 */
export function composeManagedPolicy(
  machine: Pick<ManagedPolicy.ManagedPolicy["Service"], "document" | "providers" | "summary">,
  org: { readonly organization: string | null; readonly policy: OrgProviderPolicy } | undefined,
  platform: NodeJS.Platform,
): EffectiveManagedPolicy {
  if (org === undefined) return { providers: machine.providers, summary: machine.summary };
  const known = new Set<string>(ManagedProviders.knownDriverLabels().map(({ driver }) => driver));
  // Ids this build does not know are ignored; Phi is always first.
  const orgDrivers: NonEmpty<ProviderDriverKind> = [
    PHI,
    ...new Set(
      org.policy.providers
        .filter((driver) => driver !== PHI && known.has(driver))
        .map((driver) => ProviderDriverKind.make(driver)),
    ),
  ];
  const limits = machine.document?.limits?.providers ?? {};
  const machineDrivers = limits.allowedDrivers;
  const allowedDrivers =
    machineDrivers === undefined
      ? orgDrivers
      : (nonEmpty(machineDrivers.filter((driver) => orgDrivers.includes(driver))) ??
        machineDrivers);

  const machineModels = limits.allowedModels?.[PHI];
  const orgModels = org.policy.phiModels;
  const sharedModels =
    machineModels === undefined
      ? (orgModels ?? undefined)
      : orgModels === null
        ? machineModels
        : (nonEmpty(machineModels.filter((model) => orgModels.includes(model))) ?? machineModels);
  const defaultModel = org.policy.defaultModel;
  const phiModels =
    sharedModels !== undefined && defaultModel !== null && sharedModels.includes(defaultModel)
      ? [defaultModel, ...sharedModels.filter((model) => model !== defaultModel)]
      : sharedModels;
  const allowedModels =
    phiModels === undefined
      ? limits.allowedModels
      : { ...limits.allowedModels, [PHI]: phiModels as NonEmpty<string> };
  // The simple picker (the regular one when none is left) and the default efforts cover only
  // models both policies allow.
  const picker = org.policy.modelPicker;
  const phiModelPicker = picker === null ? null : restrictModelPicker(picker, phiModels ?? null);
  const phiDefaultEfforts = restrictDefaultEfforts(
    org.policy.defaultEfforts ?? {},
    phiModels ?? null,
  );
  const phiFeaturedModels = nonEmpty(
    restrictFeaturedModels(org.policy.phiFeatured ?? [], phiModels ?? null),
  );

  // The machine's limits were checked when the policy loaded and the organization's drivers are
  // known ones, so this is valid; the machine's own overlay is the safe answer if it is not.
  const built = ManagedProviders.makeManagedProviders(
    {
      ...limits,
      allowedDrivers,
      ...(allowedModels === undefined ? {} : { allowedModels }),
    },
    machine.document?.limits?.maxRuntimeMode,
    platform,
  );
  const base: ManagedPolicySummary = machine.summary ?? {
    organization: org.organization ?? "Your organization",
    lockedSettings: [],
  };
  return {
    providers: built._tag === "Valid" ? built.providers : machine.providers,
    summary: {
      ...base,
      limits: {
        ...base.limits,
        providers: {
          ...base.limits?.providers,
          allowedDrivers,
          ...(allowedModels === undefined ? {} : { allowedModels }),
          orgAllowedDrivers: orgDrivers,
          ...(phiModelPicker === null ? {} : { phiModelPicker }),
          ...(Object.keys(phiDefaultEfforts).length === 0 ? {} : { phiDefaultEfforts }),
          ...(phiFeaturedModels === undefined ? {} : { phiFeaturedModels }),
        },
      },
    },
  };
}

/**
 * The service for one machine policy. `connectUrl: null` (sign-in off, as a machine policy can
 * set) means no organization policy applies and `set` changes nothing.
 */
export const make = Effect.fn("OrgPolicy.make")(function* (input: {
  readonly machine: Pick<
    ManagedPolicy.ManagedPolicy["Service"],
    "document" | "providers" | "summary"
  >;
  readonly organization: string | null;
  readonly connectUrl: string | null;
  /** The cloud policy the stored sign-in kept, if any. */
  readonly stored: OrgProviderPolicy | null;
}) {
  const platform = yield* HostProcess.Platform;
  const enabled = input.connectUrl !== null;
  const compose = (policy: OrgProviderPolicy | null) =>
    composeManagedPolicy(
      input.machine,
      enabled
        ? { organization: input.organization, policy: policy ?? BUILT_IN_ORG_POLICY }
        : undefined,
      platform,
    );
  let applied = input.stored;
  const ref = yield* SubscriptionRef.make(compose(applied));
  const set = Effect.fn("OrgPolicy.set")(function* (policy: OrgProviderPolicy | null) {
    if (!enabled || sameOrgPolicy(policy, applied)) return;
    applied = policy;
    const next = compose(policy);
    yield* SubscriptionRef.set(ref, next);
    yield* Effect.logInfo("Organization policy applies.", {
      source: policy === null ? "built-in" : "cloud",
      providers: next.summary?.limits?.providers?.allowedDrivers,
      fingerprint: policy?.fingerprint ?? null,
    });
  });
  return OrgPolicy.of({
    current: () => SubscriptionRef.getUnsafe(ref),
    changes: SubscriptionRef.changes(ref),
    set,
  });
});

const decodeText = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

export const layer = Layer.effect(
  OrgPolicy,
  Effect.gen(function* () {
    const machine = yield* ManagedPolicy.ManagedPolicy;
    const { organization, connectUrl } = resolveOrgSignInServer(
      machine.document?.organization,
      BUILT_IN_ORG_SIGN_IN,
    );
    // Read before settings and providers start, so an offline restart enforces the last policy.
    const raw =
      connectUrl === null
        ? null
        : yield* (yield* ServerSecretStore.ServerSecretStore).get(ORG_SIGN_IN_SECRET).pipe(
            Effect.map(Option.match({ onNone: () => null, onSome: decodeText })),
            Effect.orElseSucceed(() => null),
          );
    return yield* make({
      machine,
      organization,
      connectUrl,
      stored: storedOrgPolicy(raw, connectUrl),
    });
  }),
);
