// Exowatt distro: the P3 Code app registers its APNs token straight with each paired P3 server
// (exowatt.push.* RPCs), which decides and sends pushes itself. No relay, no T3 Connect.
import type {
  ExowattPushRegisterDeviceInput,
  ExowattPushUnregisterDeviceInput,
} from "@t3tools/contracts";

export type ExowattPushSync =
  | { readonly _tag: "register"; readonly input: ExowattPushRegisterDeviceInput }
  | { readonly _tag: "unregister"; readonly input: ExowattPushUnregisterDeviceInput }
  | { readonly _tag: "skip" };

/** What to tell every server: register this device, drop it, or nothing yet (no token). */
export function exowattPushSync(input: {
  readonly deviceId: string;
  readonly label: string | null | undefined;
  readonly bundleId: string | null | undefined;
  readonly apnsToken: string | null;
  readonly permissionGranted: boolean;
  /** The app's own switch; unset means on once iOS permission is granted. */
  readonly enabledPreference: boolean | undefined;
  /** Debug builds carry the sandbox aps-environment; TestFlight/App Store are production. */
  readonly development: boolean;
}): ExowattPushSync {
  if (input.enabledPreference === false || !input.permissionGranted) {
    return { _tag: "unregister", input: { deviceId: input.deviceId } };
  }
  const apnsToken = input.apnsToken?.trim() ?? "";
  const bundleId = input.bundleId?.trim() ?? "";
  if (!/^[0-9a-fA-F]{32,200}$/.test(apnsToken) || bundleId === "") {
    return { _tag: "skip" };
  }
  return {
    _tag: "register",
    input: {
      deviceId: input.deviceId,
      label: input.label?.trim() || "iPhone",
      apnsToken,
      bundleId,
      apnsEnvironment: input.development ? "sandbox" : "production",
      enabled: true,
    },
  };
}

export const EXOWATT_PUSH_TYPE_LABELS: Readonly<Record<string, string>> = {
  waiting_for_input: "Waiting for input",
  waiting_for_approval: "Waiting for approval",
  failed: "Failed",
  completed: "Completed",
  agent_notify: "Agent notify",
};
