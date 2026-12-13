// Exowatt distro: Notifications settings for the P3 Code app. Pushes come straight from each
// paired P3 server, leveled 1–5 on the attention scale; this screen moves the levels and shows
// each server's push log (sent / held / suppressed and why).
import type {
  EnvironmentId,
  ExowattPushLevelChange,
  ExowattPushType,
  SetPushLevelResult,
} from "@t3tools/contracts";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import * as Notifications from "expo-notifications";
import { AsyncResult } from "effect/reactivity";
import { Linking, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import * as Dialog from "../../components/ui/Dialog";
import { AppText as Text } from "../../components/ui/AppText";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { requestExowattPushSync } from "../../connection/exowatt-push-registration";
import { makePermissionStatusAtom } from "../../lib/permissionStatusAtom";
import { runtime } from "../../lib/runtime";
import { exowattPushEnvironment } from "../../state/exowatt-push";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { EXOWATT_PUSH_TYPE_LABELS } from "../agent-awareness/exowattPush";
import { requestAgentNotificationPermission } from "../agent-awareness/notificationPermissions";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

const LEVEL_NAMES = ["", "Silent", "Glance", "Normal", "Needs you", "Urgent"];
const levelName = (level: number) => `${level} ${LEVEL_NAMES[level] ?? ""}`.trim();
const hour = (value: number) => `${String(value).padStart(2, "0")}:00`;
const ACTION_NAMES = { send: "Sent", hold: "Held", suppress: "Suppressed" } as const;

function limitsFooter(data: SetPushLevelResult): string {
  const caps = data.dailyCaps.map((cap) => `${LEVEL_NAMES[cap.level]} ${cap.max}`).join(", ");
  const quiet = data.quietHours;
  return [
    "1 Silent, 2 Glance (log only), 3 Normal (no sound), 4 Needs you (sound), 5 Urgent (breaks Focus).",
    caps === "" ? null : `Daily caps: ${caps}.`,
    `Quiet hours ${hour(quiet.start)}–${hour(quiet.end)} ${quiet.timeZone} hold 3–4; 5 still goes.`,
  ]
    .filter(Boolean)
    .join(" ");
}

// Re-read on every foreground: the user may have changed it in iOS Settings.
const permissionGrantedAtom = makePermissionStatusAtom<boolean | null>({
  label: "mobile:exowatt-push-permission",
  initial: null,
  read: () =>
    Notifications.getPermissionsAsync()
      .then((permissions) => permissions.granted)
      .catch(() => false),
});

export function ExowattNotificationsScreen() {
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const permissionGranted = useAtomValue(permissionGrantedAtom);
  const setPermissionGranted = useAtomSet(permissionGrantedAtom);
  const enabledPreference = AsyncResult.isSuccess(preferences)
    ? preferences.value.exowattPushEnabled
    : undefined;
  const pushesOn = permissionGranted === true && enabledPreference !== false;

  const setPushes = async (enabled: boolean) => {
    if (!enabled) {
      await savePreferences({ exowattPushEnabled: false });
      requestExowattPushSync();
      return;
    }
    const permission = await runtime
      .runPromise(requestAgentNotificationPermission)
      .catch(() => ({ type: "unsupported" as const }));
    if (permission.type !== "granted") {
      setPermissionGranted(false);
      Dialog.alert(
        "Notifications are off",
        "Allow notifications for P3 Code in iOS Settings to get pushes.",
        [
          { text: "Cancel", style: "cancel" },
          { text: "Open Settings", onPress: () => void Linking.openSettings() },
        ],
      );
      return;
    }
    setPermissionGranted(true);
    await savePreferences({ exowattPushEnabled: true });
    requestExowattPushSync();
  };

  return (
    <SettingsScreen title="Notifications" menus={[environmentMenu]}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <SettingsSection
          title="Pushes"
          footer="Each paired P3 server sends its own threads' pushes straight to this iPhone."
        >
          <SettingsSwitchRow
            icon="bell.badge"
            label="Push notifications"
            disabled={permissionGranted === null}
            value={pushesOn}
            onValueChange={(enabled) => void setPushes(enabled)}
          />
        </SettingsSection>
        {selectedTargets.length === 0 ? (
          <Text className="text-foreground-muted">Connect a P3 server to set push levels.</Text>
        ) : (
          selectedTargets.map((target) => (
            <ServerPushSettings
              key={target.environmentId}
              environmentId={target.environmentId}
              label={target.label}
            />
          ))
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

function ServerPushSettings(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const levels = useEnvironmentQuery(
    exowattPushEnvironment.levels({ environmentId: props.environmentId, input: {} }),
  );
  const log = useEnvironmentQuery(
    exowattPushEnvironment.log({ environmentId: props.environmentId, input: { limit: 30 } }),
  );
  const changeLevel = useAtomCommand(exowattPushEnvironment.changeLevel, "push level change");

  const change = async (
    target:
      | { readonly type: ExowattPushType }
      | { readonly project: string }
      | { readonly thread: string },
    next: ExowattPushLevelChange,
  ) => {
    const result = await changeLevel({
      environmentId: props.environmentId,
      input: { ...target, change: next },
    });
    if (result._tag === "Success") levels.refresh();
  };

  const pickChange = (title: string, target: Parameters<typeof change>[0]) =>
    Dialog.alert(title, undefined, [
      { text: "Louder", onPress: () => void change(target, "louder") },
      { text: "Quieter", onPress: () => void change(target, "quieter") },
      { text: "Mute", onPress: () => void change(target, "mute") },
      { text: "Reset", onPress: () => void change(target, "reset") },
      { text: "Cancel", style: "cancel" },
    ]);

  const data = levels.data;
  return (
    <>
      <SettingsSection
        title={`${props.label} · Levels`}
        footer={data === null ? undefined : limitsFooter(data)}
      >
        {data === null ? (
          <View className="p-4">
            <Text className="text-sm text-foreground-muted">
              {levels.error ?? "Loading push levels…"}
            </Text>
          </View>
        ) : (
          <>
            {data.types.map((entry) => (
              <SettingsRow
                key={entry.type}
                icon="slider.horizontal.3"
                label={EXOWATT_PUSH_TYPE_LABELS[entry.type] ?? entry.type}
                value={
                  entry.level === entry.defaultLevel
                    ? levelName(entry.level)
                    : `${levelName(entry.level)} (default ${entry.defaultLevel})`
                }
                onPress={() =>
                  pickChange(EXOWATT_PUSH_TYPE_LABELS[entry.type] ?? entry.type, {
                    type: entry.type,
                  })
                }
              />
            ))}
            {data.overrides
              .filter((override) => override.scope !== "type")
              .map((override) => (
                <SettingsRow
                  key={`${override.scope}:${override.key}`}
                  icon="slider.horizontal.3"
                  label={`${override.scope === "project" ? "Project" : "Thread"} ${override.key.slice(0, 8)}`}
                  value={
                    override.muted
                      ? "Muted"
                      : `${override.delta > 0 ? "+" : ""}${override.delta} level${Math.abs(override.delta) === 1 ? "" : "s"}`
                  }
                  onPress={() =>
                    pickChange(
                      `${override.scope === "project" ? "Project" : "Thread"} pushes`,
                      override.scope === "project"
                        ? { project: override.key }
                        : { thread: override.key },
                    )
                  }
                />
              ))}
          </>
        )}
      </SettingsSection>
      <SettingsSection title={`${props.label} · Push log`}>
        {log.data === null || log.data.entries.length === 0 ? (
          <View className="p-4">
            <Text className="text-sm text-foreground-muted">
              {log.error ?? (log.data === null ? "Loading push log…" : "No pushes yet.")}
            </Text>
          </View>
        ) : (
          log.data.entries.map((entry) => (
            <View key={entry.id} className="bg-grouped-card">
              <ListRowLayout
                icon={
                  entry.action === "send"
                    ? "checkmark.circle"
                    : entry.action === "hold"
                      ? "clock"
                      : "slash.circle"
                }
                label={entry.title || (EXOWATT_PUSH_TYPE_LABELS[entry.type] ?? entry.type)}
                description={`${ACTION_NAMES[entry.action]} · ${levelName(entry.level)} · ${entry.reason} · ${new Date(entry.createdAt).toLocaleString()}`}
              />
            </View>
          ))
        )}
      </SettingsSection>
    </>
  );
}
