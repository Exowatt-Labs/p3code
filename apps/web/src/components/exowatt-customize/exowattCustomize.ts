import type {
  ClientSettings,
  ExowattAccent,
  ExowattStatusLightBlink,
} from "@t3tools/contracts/settings";

export const EXOWATT_ACCENT_PRESETS: ReadonlyArray<{
  readonly id: ExowattAccent;
  readonly label: string;
  readonly color: string;
}> = [
  { id: "sunrise", label: "Sunrise", color: "oklch(0.67 0.2 45)" },
  { id: "amber", label: "Amber", color: "oklch(0.59 0.16 75)" },
  { id: "ocean", label: "Ocean", color: "oklch(0.61 0.18 245)" },
  { id: "orchid", label: "Orchid", color: "oklch(0.62 0.2 315)" },
];

const STATUS_LIGHT_DURATION: Record<ExowattStatusLightBlink, string> = {
  off: "0s",
  subtle: "3.4s",
  standard: "2s",
  strong: "1.15s",
};

export type ExowattCustomizationSettings = Pick<
  ClientSettings,
  | "exowatt.accent"
  | "exowatt.newThreadSunrise"
  | "exowatt.sidebarDensity"
  | "exowatt.sidebarSort"
  | "exowatt.statusLightBlink"
>;

// Theme deliberately has no `exowatt.*` key: the Customize page reads and
// writes the upstream appearance preference through useTheme, so Settings >
// Appearance and Customize can never disagree.
export function selectExowattCustomization(settings: ClientSettings): ExowattCustomizationSettings {
  return {
    "exowatt.accent": settings["exowatt.accent"],
    "exowatt.newThreadSunrise": settings["exowatt.newThreadSunrise"],
    "exowatt.sidebarDensity": settings["exowatt.sidebarDensity"],
    "exowatt.sidebarSort": settings["exowatt.sidebarSort"],
    "exowatt.statusLightBlink": settings["exowatt.statusLightBlink"],
  };
}

export function applyExowattCustomization(
  root: HTMLElement,
  settings: ExowattCustomizationSettings,
): void {
  const accent =
    EXOWATT_ACCENT_PRESETS.find((preset) => preset.id === settings["exowatt.accent"]) ??
    EXOWATT_ACCENT_PRESETS[0]!;
  const blink = settings["exowatt.statusLightBlink"];

  root.dataset.exowattAccent = accent.id;
  root.dataset.exowattNewThreadSunrise = settings["exowatt.newThreadSunrise"] ? "on" : "off";
  root.dataset.exowattSidebarDensity = settings["exowatt.sidebarDensity"];
  root.dataset.exowattSidebarSort = settings["exowatt.sidebarSort"];
  root.dataset.exowattStatusLightBlink = blink;
  root.style.setProperty("--exowatt-accent", accent.color);
  root.style.setProperty("--exowatt-status-light-duration", STATUS_LIGHT_DURATION[blink]);
}

export const EXOWATT_CUSTOMIZATION_STYLES = `
html[data-exowatt-accent] {
  --primary: var(--exowatt-accent) !important;
  --ring: var(--exowatt-accent) !important;
  --message-action: var(--exowatt-accent) !important;
  --update: var(--exowatt-accent) !important;
}

html[data-exowatt-new-thread-sunrise="off"] [data-draft-hero-backdrop="true"] {
  display: none !important;
}

@media (prefers-reduced-transparency: reduce) {
  [data-draft-hero-artwork="true"] {
    opacity: 0 !important;
  }
}

html[data-exowatt-status-light-blink="off"] [data-status-light="running"] {
  animation: none !important;
}

html[data-exowatt-status-light-blink]:not([data-exowatt-status-light-blink="off"])
  [data-status-light="running"] {
  animation-duration: var(--exowatt-status-light-duration) !important;
}

html[data-exowatt-status-light-blink="subtle"] [data-status-light="running"] {
  opacity: 0.82;
}

html[data-exowatt-status-light-blink="strong"] [data-status-light="running"] {
  filter: saturate(1.2);
}

html[data-exowatt-sidebar-density="compact"] {
  --sidebar-content-inset: 0.25rem;
  --sidebar-control-gap: 0.375rem;
  --sidebar-row-content-inset: 0.5rem;
}

html[data-exowatt-sidebar-density="compact"]
  [data-sidebar="menu-button"][data-size="default"] {
  height: 1.75rem;
  padding-block: 0.25rem;
}

html[data-exowatt-sidebar-density="compact"] [data-sidebar="menu"] {
  gap: 0.125rem;
}
`;
