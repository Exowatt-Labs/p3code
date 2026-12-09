// Exowatt distro: keeps this device's APNs registration current on every paired P3 server.
import { EnvironmentRegistry } from "@t3tools/client-runtime/connection";
import { request } from "@t3tools/client-runtime/rpc";
import { WS_METHODS } from "@t3tools/contracts";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AppState, Platform } from "react-native";

import { exowattPushSync } from "../features/agent-awareness/exowattPush";
import { loadPreferences } from "../persistence/imperative";
import * as MobileStorage from "../persistence/mobile-storage";

const REQUEST_TIMEOUT_MS = 15_000;

export function isExowattPushBuild(): boolean {
  return Platform.OS === "ios" && Constants.expoConfig?.extra?.appVariant === "exowatt";
}

let requestSync: (() => void) | null = null;

/** Re-sends registration (or unregistration) to every server, e.g. after the app's switch moved. */
export function requestExowattPushSync(): void {
  requestSync?.();
}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    if (!isExowattPushBuild()) return;
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const storage = yield* MobileStorage.MobileStorage;
    const syncRequests = yield* Queue.sliding<void>(1);
    const offer = () => Queue.offerUnsafe(syncRequests, undefined);
    let observedToken: string | null = null;

    const sync = Effect.gen(function* () {
      const deviceId = yield* storage.loadOrCreateAgentAwarenessDeviceId;
      const [permissions, preferences] = yield* Effect.promise(() =>
        Promise.all([
          Notifications.getPermissionsAsync().catch(() => null),
          loadPreferences().catch(() => null),
        ]),
      );
      const permissionGranted = permissions?.granted === true;
      const apnsToken =
        observedToken ??
        (permissionGranted
          ? yield* Effect.promise(() =>
              Notifications.getDevicePushTokenAsync()
                .then((token) => (typeof token.data === "string" ? token.data : null))
                .catch(() => null),
            )
          : null);
      const next = exowattPushSync({
        deviceId,
        label: Constants.deviceName,
        bundleId: Constants.expoConfig?.ios?.bundleIdentifier,
        apnsToken,
        permissionGranted,
        enabledPreference: preferences?.exowattPushEnabled,
        development: __DEV__,
      });
      if (next._tag === "skip") return;
      const entries = yield* SubscriptionRef.get(registry.entries);
      yield* Effect.forEach(
        entries.keys(),
        (environmentId) =>
          registry
            .run(
              environmentId,
              next._tag === "register"
                ? request(WS_METHODS.exowattPushRegisterDevice, next.input)
                : request(WS_METHODS.exowattPushUnregisterDevice, next.input),
            )
            // Servers without the RPC (stock or older P3) fail here; the next trigger retries.
            .pipe(Effect.timeout(`${REQUEST_TIMEOUT_MS} millis`), Effect.ignoreCause),
        { concurrency: "unbounded", discard: true },
      );
    }).pipe(Effect.ignoreCause, Effect.withSpan("mobile.exowattPush.sync"));

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        requestSync = offer;
        const tokenSubscription = Notifications.addPushTokenListener((token) => {
          if (typeof token.data === "string") observedToken = token.data;
          offer();
        });
        const appStateSubscription = AppState.addEventListener("change", (state) => {
          if (state === "active") offer();
        });
        return { tokenSubscription, appStateSubscription };
      }),
      ({ tokenSubscription, appStateSubscription }) =>
        Effect.sync(() => {
          if (requestSync === offer) requestSync = null;
          tokenSubscription.remove();
          appStateSubscription.remove();
        }),
    );
    // A server added, or one coming back online, gets this device's registration again.
    yield* SubscriptionRef.changes(registry.entries).pipe(
      Stream.switchMap((entries) =>
        Stream.mergeAll(
          [...entries.keys()].map((environmentId) =>
            registry.stateChanges(environmentId).pipe(
              Stream.map((state) => state.phase === "connected"),
              Stream.changes,
              Stream.filter((connected) => connected),
              Stream.catchCause(() => Stream.empty),
            ),
          ),
          { concurrency: "unbounded" },
        ),
      ),
      Stream.runForEach(() => Effect.sync(offer)),
      Effect.forkScoped,
    );
    yield* Stream.fromQueue(syncRequests).pipe(
      Stream.debounce("500 millis"),
      Stream.runForEach(() => sync),
      Effect.forkScoped,
    );
    offer();
  }),
);
