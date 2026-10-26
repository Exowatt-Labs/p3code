import type {
  ExowattAccent,
  ExowattSidebarDensity,
  ExowattSidebarProjectSort,
  ExowattSidebarThreadSortMode,
  ExowattStatusLightBlink,
} from "@t3tools/contracts/settings";
import { Link } from "@tanstack/react-router";
import {
  ArrowUpRightIcon,
  FlaskConicalIcon,
  ListFilterIcon,
  PaletteIcon,
  SparklesIcon,
  SunMediumIcon,
} from "lucide-react";

import { IS_DEV_BUILD } from "../../branding";
import {
  useClientSettings,
  updateClientSettings,
  usePrimarySettings,
  useUpdatePrimarySettings,
} from "../../hooks/useSettings";
import { useTheme } from "../../hooks/useTheme";
import { cn } from "../../lib/utils";
import type { ThemePreferenceMode } from "../../themePalette";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { EXOWATT_SIDEBAR_PROJECT_SORT_OPTIONS } from "../exowatt/exowattSidebarProjectSort";
import { EXOWATT_ACCENT_PRESETS, selectExowattCustomization } from "./exowattCustomize";

const THEME_OPTIONS: ReadonlyArray<{ value: ThemePreferenceMode; label: string }> = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

const BLINK_LABELS: Record<Exclude<ExowattStatusLightBlink, "off">, string> = {
  subtle: "Subtle",
  standard: "Standard",
  strong: "Strong",
};

const SORT_LABELS: Record<ExowattSidebarThreadSortMode, string> = {
  activity: "Recent activity",
  created_at: "Date created",
  name: "Name",
  status: "Status",
  manual: "Manual",
};

/** Experimental P3 features, each off by default. */
function ExowattExperimentalSection() {
  const orchestratorTab = useClientSettings((settings) => settings["exowatt.orchestratorTab"]);
  const threadSignals = usePrimarySettings((settings) => settings.exowattThreadSignals);
  const updateSettings = useUpdatePrimarySettings();
  return (
    <SettingsSection icon={<FlaskConicalIcon className="size-4.5" />} title="Experimental">
      <SettingsRow
        title="Orchestrator tab"
        description="A sidebar tab above Customize: chat with your orchestrator thread while every other thread reports live green, yellow and red signals. This device only."
        control={
          <Switch
            aria-label="Orchestrator tab"
            checked={orchestratorTab}
            onCheckedChange={(checked) =>
              updateClientSettings({ "exowatt.orchestratorTab": Boolean(checked) })
            }
          />
        }
      />
      <SettingsRow
        title="Thread signals for agents"
        description="Give agents on this server the t3_signal_emit, t3_thread_signals and t3_signal_ack tools that feed the Orchestrator tab."
        control={
          <Switch
            aria-label="Thread signals for agents"
            checked={threadSignals}
            onCheckedChange={(checked) =>
              updateSettings({ exowattThreadSignals: Boolean(checked) })
            }
          />
        }
      />
    </SettingsSection>
  );
}

export const DEV_ACCENT_LOCK_NOTE = "Dev build uses the blueprint theme";

function AccentPicker({
  value,
  onChange,
  disabled = false,
}: {
  readonly value: ExowattAccent;
  readonly onChange: (accent: ExowattAccent) => void;
  readonly disabled?: boolean;
}) {
  return (
    <div className="flex flex-col items-end gap-1.5">
      <div
        aria-disabled={disabled || undefined}
        aria-label="Exowatt accent color"
        className={cn("flex flex-wrap gap-1.5", disabled && "opacity-50")}
        role="radiogroup"
      >
        {EXOWATT_ACCENT_PRESETS.map((preset) => (
          <button
            key={preset.id}
            aria-checked={!disabled && preset.id === value}
            aria-label={preset.label}
            className={cn(
              "flex h-8 items-center gap-2 rounded-lg border px-2.5 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed",
              !disabled && preset.id === value
                ? "border-ring bg-accent text-accent-foreground"
                : "border-border bg-background text-muted-foreground enabled:hover:bg-accent enabled:hover:text-foreground",
            )}
            disabled={disabled}
            onClick={() => onChange(preset.id)}
            role="radio"
            type="button"
          >
            <span
              aria-hidden="true"
              className="size-3.5 rounded-full ring-1 ring-black/10 dark:ring-white/15"
              style={{ background: preset.color }}
            />
            {preset.label}
          </button>
        ))}
      </div>
      {disabled ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground" data-dev-accent-note>
          <span
            aria-hidden="true"
            className="size-2.5 rounded-full bg-primary ring-1 ring-black/10 dark:ring-white/15"
          />
          {DEV_ACCENT_LOCK_NOTE}
        </p>
      ) : null}
    </div>
  );
}

export function ExowattCustomizeAppearancePage() {
  const settings = useClientSettings(selectExowattCustomization);
  const { appearanceMode, setAppearanceMode } = useTheme();
  const blink = settings["exowatt.statusLightBlink"];
  const blinkEnabled = blink !== "off";
  const blinkIntensity = blinkEnabled ? blink : "standard";

  const updateTheme = (value: string) => {
    if (value === "light" || value === "dark" || value === "system") {
      setAppearanceMode(value);
    }
  };
  const updateBlinkIntensity = (value: string | null) => {
    if (value === "subtle" || value === "standard" || value === "strong") {
      updateClientSettings({ "exowatt.statusLightBlink": value });
    }
  };
  const updateDensity = (value: string | null) => {
    if (value === "comfortable" || value === "compact") {
      updateClientSettings({ "exowatt.sidebarDensity": value as ExowattSidebarDensity });
    }
  };
  const updateSort = (value: string | null) => {
    if (value === "activity" || value === "created_at" || value === "name" || value === "status") {
      updateClientSettings({ "exowatt.sidebarSort": value });
    }
  };

  return (
    <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
      <WorkspacePageContainer className="gap-10">
        <section className="relative overflow-hidden rounded-2xl border border-border bg-card px-5 py-6 sm:px-6">
          <div
            aria-hidden="true"
            className="absolute inset-0 opacity-80"
            style={{
              background:
                "radial-gradient(34rem 15rem at 12% 110%, color-mix(in oklab, var(--exowatt-accent) 22%, transparent), transparent)",
            }}
          />
          <div className="relative max-w-2xl">
            <div className="mb-3 flex size-9 items-center justify-center rounded-xl bg-primary/12 text-primary">
              <SunMediumIcon className="size-5" />
            </div>
            <h2 className="text-xl font-semibold tracking-tight">Make P3 Code feel like yours.</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              These P3-specific choices update instantly and stay on this device.
            </p>
          </div>
        </section>

        <SettingsSection icon={<PaletteIcon className="size-4.5" />} title="Look and feel">
          <SettingsRow
            title="Theme"
            description="Use a light or dark workspace, or follow your system."
            control={
              <ToggleGroup
                aria-label="Theme"
                value={[appearanceMode]}
                variant="segmented"
                onValueChange={(value) => {
                  const next = value[0];
                  if (next) updateTheme(next);
                }}
              >
                {THEME_OPTIONS.map((option) => (
                  <Toggle key={option.value} value={option.value}>
                    {option.label}
                  </Toggle>
                ))}
              </ToggleGroup>
            }
          />
          <SettingsRow
            title="Exowatt accent"
            description={
              IS_DEV_BUILD
                ? "Locked to blueprint blue so the dev build is never mistaken for production."
                : "Sunrise orange is the P3 default; choose another signal color when you want it."
            }
            control={
              <AccentPicker
                disabled={IS_DEV_BUILD}
                value={settings["exowatt.accent"]}
                onChange={(value) => updateClientSettings({ "exowatt.accent": value })}
              />
            }
          />
          <SettingsRow
            title="New-thread sunrise"
            description="Show the warm sunrise visual behind a fresh thread."
            control={
              <Switch
                aria-label="Show new-thread sunrise"
                checked={settings["exowatt.newThreadSunrise"]}
                onCheckedChange={(checked) =>
                  updateClientSettings({ "exowatt.newThreadSunrise": checked })
                }
              />
            }
          />
        </SettingsSection>

        <SettingsSection icon={<SparklesIcon className="size-4.5" />} title="Motion and signals">
          <SettingsRow
            title="Status-light blink"
            description="Animate active agent and thread status lights at your preferred intensity."
            control={
              <div className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className="size-2.5 animate-status-pulse rounded-full bg-info"
                  data-status-light="running"
                />
                <Switch
                  aria-label="Blink status lights"
                  checked={blinkEnabled}
                  onCheckedChange={(checked) =>
                    updateClientSettings({
                      "exowatt.statusLightBlink": checked ? blinkIntensity : "off",
                    })
                  }
                />
                <Select value={blinkIntensity} onValueChange={updateBlinkIntensity}>
                  <SelectTrigger
                    aria-label="Status-light blink intensity"
                    className="w-28"
                    disabled={!blinkEnabled}
                    size="compact"
                  >
                    <SelectValue>{BLINK_LABELS[blinkIntensity]}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    {Object.entries(BLINK_LABELS).map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            }
          />
        </SettingsSection>

        <SettingsSection icon={<ListFilterIcon className="size-4.5" />} title="Sidebar">
          <SettingsRow
            title="Density"
            description="Choose roomier rows or fit more navigation into the same space."
            control={
              <Select value={settings["exowatt.sidebarDensity"]} onValueChange={updateDensity}>
                <SelectTrigger aria-label="Sidebar density" className="w-36">
                  <SelectValue>
                    {settings["exowatt.sidebarDensity"] === "compact" ? "Compact" : "Comfortable"}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="comfortable">Comfortable</SelectItem>
                  <SelectItem value="compact">Compact</SelectItem>
                </SelectPopup>
              </Select>
            }
          />
          <SettingsRow
            title="Group by project"
            description="Section threads under collapsible project headers; off keeps one flat stream. To merge the same repository across environments into one project, use Settings → General → Organization."
            control={
              <Switch
                aria-label="Group threads by project"
                checked={settings["exowatt.sidebarGroupByProject"]}
                onCheckedChange={(checked) =>
                  updateClientSettings({ "exowatt.sidebarGroupByProject": checked })
                }
              />
            }
          />
          {settings["exowatt.sidebarGroupByProject"] ? (
            <SettingsRow
              title="Project sort order"
              description="Choose how project sections appear. Manual lets you drag section headers to reorder them."
              control={
                <Select
                  value={settings["exowatt.sidebarProjectSort"]}
                  onValueChange={(value) => {
                    if (
                      EXOWATT_SIDEBAR_PROJECT_SORT_OPTIONS.some((option) => option.value === value)
                    ) {
                      updateClientSettings({
                        "exowatt.sidebarProjectSort": value as ExowattSidebarProjectSort,
                      });
                    }
                  }}
                >
                  <SelectTrigger aria-label="Project sort order" className="w-44">
                    <SelectValue>
                      {
                        EXOWATT_SIDEBAR_PROJECT_SORT_OPTIONS.find(
                          (option) => option.value === settings["exowatt.sidebarProjectSort"],
                        )?.label
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    {EXOWATT_SIDEBAR_PROJECT_SORT_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              }
            />
          ) : null}
          <SettingsRow
            title="Nest dispatched threads under their origin"
            description="Show visible dispatched threads directly below the thread that created them, with collapsible parent rows."
            control={
              <Switch
                aria-label="Nest dispatched threads under their origin"
                checked={settings["exowatt.sidebarNestDispatched"]}
                onCheckedChange={(checked) =>
                  updateClientSettings({ "exowatt.sidebarNestDispatched": checked })
                }
              />
            }
          />
          <SettingsRow
            title="Default thread sort"
            description="Set the initial ordering used by the thread sidebar."
            control={
              <Select value={settings["exowatt.sidebarSort"]} onValueChange={updateSort}>
                <SelectTrigger aria-label="Default thread sort" className="w-40">
                  <SelectValue>{SORT_LABELS[settings["exowatt.sidebarSort"]]}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {Object.entries(SORT_LABELS).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
        </SettingsSection>

        <SettingsSection icon={<SparklesIcon className="size-4.5" />} title="Chat">
          <SettingsRow
            title="Session-state callouts"
            description="Show how Phi turns ended: the state chip and question in the chat header, and the timeline card with open items and the feads epic. The pending-question banner is unaffected."
            control={
              <Switch
                aria-label="Session-state callouts"
                checked={settings["exowatt.workspaceStateCallouts"]}
                onCheckedChange={(checked) =>
                  updateClientSettings({ "exowatt.workspaceStateCallouts": checked })
                }
              />
            }
          />
        </SettingsSection>

        <ExowattExperimentalSection />

        <section className="flex flex-col gap-4 rounded-2xl border border-border bg-card px-5 py-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-sm font-semibold">Looking for the rest?</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Providers, keybindings, advanced appearance, and general behavior stay in Settings.
            </p>
          </div>
          <Button
            render={<Link to="/settings/general" />}
            size="sm"
            variant="outline"
            className="shrink-0"
          >
            Open Settings
            <ArrowUpRightIcon className="size-3.5" />
          </Button>
        </section>
      </WorkspacePageContainer>
    </div>
  );
}
