import { BUILT_IN_THEMES } from "@t3tools/shared/themePalettes";

import { useEnvironmentThemeDefinitions } from "../../hooks/useEnvironmentTheme";
import { SettingsRow } from "../settings/settingsLayout";
import {
  useClearScopedSettings,
  useScopedSettings,
  useScopedSettingSource,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "../settings/useScopedSettings";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

const MACHINE_THEME = "";

/** exowatt: a project's theme, shown while one of its threads is open. Project scope only. */
export function ExowattProjectThemeRow() {
  const theme = useScopedSettings((settings) => settings.defaultTheme);
  const source = useScopedSettingSource(["defaultTheme"]);
  const mixed = useScopedSettingsMixed(["defaultTheme"]);
  const updateSettings = useUpdateScopedSettings();
  const clearSettings = useClearScopedSettings();
  // shortcut: lists only the themes this client can paint (built-ins and its theme environment's
  // published ones); a project on another machine can still name that machine's themes by agent.
  const themes = [...BUILT_IN_THEMES, ...useEnvironmentThemeDefinitions()];
  const value = mixed ? null : source === "project" ? theme : MACHINE_THEME;
  const label = (id: string | null) =>
    id === null
      ? "Mixed"
      : id === MACHINE_THEME
        ? "Same as this app"
        : (themes.find((candidate) => candidate.id === id)?.label ?? id);

  return (
    <SettingsRow
      serverScoped
      settingKeys={["defaultTheme"]}
      mixed={mixed}
      title="Theme"
      description="Colors shown on web and desktop while a thread in this project is open."
      control={
        <Select
          value={value}
          onValueChange={(next) => {
            if (next === MACHINE_THEME) clearSettings(["defaultTheme"]);
            else if (typeof next === "string") updateSettings({ defaultTheme: next });
          }}
        >
          <SelectTrigger size="sm" aria-label="Project theme">
            <SelectValue>{label}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem value={MACHINE_THEME}>{label(MACHINE_THEME)}</SelectItem>
            {themes.map((candidate) => (
              <SelectItem key={candidate.id} value={candidate.id}>
                {candidate.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
