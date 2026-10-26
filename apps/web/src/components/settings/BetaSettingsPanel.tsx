import { useAuth } from "@clerk/react";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { Link } from "@tanstack/react-router";

import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { useClientSettings } from "../../hooks/useSettings";
import { useT3ConnectAuthPrompt } from "../clerk/useT3ConnectAuthPrompt";
import { ExowattExperimentalSection } from "../exowatt-customize/ExowattAppearanceSections";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { ScopedSwitch } from "./ScopedSwitch";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { EXOWATT_HIDDEN_SETTING_IDS, searchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

/** Features that are still settling in. Some are on by default; each can be turned off here. */
export function BetaSettingsPanel() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  // exowatt: P3 groups threads by project, which keeps the Working section off (Sidebar.tsx).
  const groupedByProject = useClientSettings((s) => s["exowatt.sidebarGroupByProject"]);
  return (
    <SettingsPageContainer>
      <SettingsSection id="beta" title="Beta">
        {/* exowatt: P3 ships one look, the new design (D1); `redesignEnabled` still works. */}
        {EXOWATT_HIDDEN_SETTING_IDS.has("new-design") ? null : (
          <SettingsRow
            {...searchableSetting("new-design")}
            description="A true black dark mode, dimmer read threads, and simpler composer controls. Turn it off for the classic look."
            resetAction={
              settings.redesignEnabled !== DEFAULT_UNIFIED_SETTINGS.redesignEnabled ? (
                <SettingResetButton
                  label="new design"
                  onClick={() =>
                    updateSettings({ redesignEnabled: DEFAULT_UNIFIED_SETTINGS.redesignEnabled })
                  }
                />
              ) : null
            }
            control={
              <Switch
                checked={settings.redesignEnabled}
                onCheckedChange={(checked) => updateSettings({ redesignEnabled: Boolean(checked) })}
                aria-label="New design"
              />
            }
          />
        )}
        <SettingsRow
          {...searchableSetting("working-shelf")}
          description={
            groupedByProject
              ? "Off while threads are grouped by project. Turn off Group threads by project in Customize to use it."
              : "Fold working and monitoring threads into a Working section. They return to the top of the inbox when they need you."
          }
          resetAction={
            settings.sidebarWorkingShelfEnabled !==
            DEFAULT_UNIFIED_SETTINGS.sidebarWorkingShelfEnabled ? (
              <SettingResetButton
                label="working section"
                onClick={() =>
                  updateSettings({
                    sidebarWorkingShelfEnabled: DEFAULT_UNIFIED_SETTINGS.sidebarWorkingShelfEnabled,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.sidebarWorkingShelfEnabled && !groupedByProject}
              disabled={groupedByProject}
              onCheckedChange={(checked) =>
                updateSettings({ sidebarWorkingShelfEnabled: Boolean(checked) })
              }
              aria-label="Working section"
            />
          }
        />
        {/* Clerk is only mounted when this build has T3 Connect. exowatt: guest links stay hidden (D4). */}
        {EXOWATT_HIDDEN_SETTING_IDS.has("guest-links") ? null : hasCloudPublicConfig() ? (
          <GuestLinksRowWithSignIn />
        ) : (
          <GuestLinksRow />
        )}
      </SettingsSection>
      {/* exowatt: P3's experimental toggles (Orchestrator tab, thread signals). */}
      <ExowattExperimentalSection />
    </SettingsPageContainer>
  );
}

/** Signed out of T3 Connect, the row offers to sign in instead of its switch. */
function GuestLinksRowWithSignIn() {
  const { isSignedIn } = useAuth();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();
  // `isSignedIn` is undefined until Clerk loads.
  if (isSignedIn !== false) return <GuestLinksRow />;
  return (
    <SettingsRow
      {...searchableSetting("guest-links")}
      description="Share a thread with a guest who watches it live in their browser and sends messages you approve. Sign in to T3 Connect to use guest links."
      control={
        <Button size="sm" variant="outline" onClick={openAuthPrompt}>
          Sign in
        </Button>
      }
    />
  );
}

function GuestLinksRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("guest-links")}
      settingKeys={["guestSharingEnabled"]}
      description={
        <>
          Share a thread with a guest who watches it live in their browser and sends messages you
          approve. Needs T3 Connect: sign in and link this machine in{" "}
          <Link to="/settings/connections" className="underline underline-offset-2">
            Connections
          </Link>
          . While it is off, every guest link stops working.
        </>
      }
      control={
        <ScopedSwitch
          settingKeys={["guestSharingEnabled"]}
          checked={settings.guestSharingEnabled}
          onCheckedChange={(checked) => updateSettings({ guestSharingEnabled: Boolean(checked) })}
          aria-label="Guest links"
        />
      }
    />
  );
}
