import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import {
  applyExowattCustomization,
  EXOWATT_ACCENT_PRESETS,
  EXOWATT_CUSTOMIZATION_STYLES,
  EXOWATT_DEV_ACCENT,
  resolveExowattAccent,
  selectExowattCustomization,
} from "./exowattCustomize";

function createRootStub(): HTMLElement {
  const properties = new Map<string, string>();
  return {
    dataset: {},
    style: {
      getPropertyValue: (name: string) => properties.get(name) ?? "",
      setProperty: (name: string, value: string) => {
        properties.set(name, value);
      },
    },
  } as unknown as HTMLElement;
}

describe("applyExowattCustomization", () => {
  it("applies the persisted defaults as live document tokens", () => {
    const root = createRootStub();

    applyExowattCustomization(root, DEFAULT_CLIENT_SETTINGS);

    expect(root.dataset.exowattAccent).toBe("sunrise");
    expect(root.dataset.exowattNewThreadSunrise).toBe("on");
    expect(root.dataset.exowattSidebarDensity).toBe("comfortable");
    expect(root.dataset.exowattSidebarSort).toBe("activity");
    expect(root.dataset.exowattStatusLightBlink).toBe("standard");
    expect(root.style.getPropertyValue("--exowatt-accent-light")).not.toBe("");
    expect(root.dataset.exowattDevBuild).toBe("off");
  });

  it("maps disabled and compact choices onto shared integration selectors", () => {
    const root = createRootStub();

    applyExowattCustomization(root, {
      ...DEFAULT_CLIENT_SETTINGS,
      "exowatt.newThreadSunrise": false,
      "exowatt.sidebarDensity": "compact",
      "exowatt.statusLightBlink": "off",
    });

    expect(root.dataset.exowattNewThreadSunrise).toBe("off");
    expect(root.dataset.exowattSidebarDensity).toBe("compact");
    expect(root.dataset.exowattStatusLightBlink).toBe("off");
    expect(EXOWATT_CUSTOMIZATION_STYLES).toContain('[data-status-light="running"]');
    expect(EXOWATT_CUSTOMIZATION_STYLES).toContain('[data-draft-hero-backdrop="true"]');
    expect(EXOWATT_CUSTOMIZATION_STYLES).toContain("@media (prefers-reduced-transparency: reduce)");
    expect(EXOWATT_CUSTOMIZATION_STYLES).toContain('[data-draft-hero-artwork="true"]');
  });

  // Regression: a parallel `exowatt.theme` client setting used to override the
  // upstream appearance mode on every settings change, so Settings > Appearance
  // could never leave "System". Theme is owned by useTheme alone now.
  it("does not own or apply a theme preference", () => {
    const root = createRootStub();
    const selected = selectExowattCustomization({
      ...DEFAULT_CLIENT_SETTINGS,
      ...({ "exowatt.theme": "dark" } as Record<string, unknown>),
    } as typeof DEFAULT_CLIENT_SETTINGS);

    expect(Object.keys(selected)).not.toContain("exowatt.theme");
    expect(Object.keys(DEFAULT_CLIENT_SETTINGS)).not.toContain("exowatt.theme");

    applyExowattCustomization(root, DEFAULT_CLIENT_SETTINGS);
    expect(root.dataset.theme).toBeUndefined();
    expect(root.dataset.appearanceMode).toBeUndefined();
  });
});

describe("resolveExowattAccent", () => {
  it("honours the user's accent in production builds", () => {
    const resolved = resolveExowattAccent({ "exowatt.accent": "orchid" }, { isDevBuild: false });

    expect(resolved).toEqual({
      id: "orchid",
      color: EXOWATT_ACCENT_PRESETS.find((preset) => preset.id === "orchid")!.color,
      darkColor: EXOWATT_ACCENT_PRESETS.find((preset) => preset.id === "orchid")!.color,
      forced: false,
    });
  });

  it("forces the blueprint accent in dev builds regardless of the setting", () => {
    for (const preset of EXOWATT_ACCENT_PRESETS) {
      const resolved = resolveExowattAccent({ "exowatt.accent": preset.id }, { isDevBuild: true });
      expect(resolved).toEqual({
        id: "blueprint",
        color: EXOWATT_DEV_ACCENT.light,
        darkColor: EXOWATT_DEV_ACCENT.dark,
        forced: true,
      });
    }
    expect(EXOWATT_DEV_ACCENT.light).not.toBe(EXOWATT_DEV_ACCENT.dark);
  });

  it("marks the document as a dev build only when forced", () => {
    const prod = createRootStub();
    applyExowattCustomization(prod, DEFAULT_CLIENT_SETTINGS, { isDevBuild: false });
    expect(prod.dataset.exowattDevBuild).toBe("off");
    expect(prod.dataset.exowattAccent).toBe("sunrise");
    expect(prod.style.getPropertyValue("--exowatt-accent-light")).toBe(
      EXOWATT_ACCENT_PRESETS[0]!.color,
    );

    const dev = createRootStub();
    applyExowattCustomization(dev, DEFAULT_CLIENT_SETTINGS, { isDevBuild: true });
    expect(dev.dataset.exowattDevBuild).toBe("on");
    expect(dev.dataset.exowattAccent).toBe("blueprint");
    expect(dev.style.getPropertyValue("--exowatt-accent-light")).toBe(EXOWATT_DEV_ACCENT.light);
    expect(dev.style.getPropertyValue("--exowatt-accent-dark")).toBe(EXOWATT_DEV_ACCENT.dark);

    // The appearance (light/dark) stays with useTheme; only the accent is pinned.
    expect(dev.dataset.theme).toBeUndefined();
    expect(EXOWATT_CUSTOMIZATION_STYLES).toContain(
      'html[data-exowatt-dev-build="on"] [data-app-sidebar]',
    );
    expect(EXOWATT_CUSTOMIZATION_STYLES).toContain("html[data-exowatt-accent].dark");
  });
});
