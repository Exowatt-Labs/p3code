import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import {
  applyExowattCustomization,
  EXOWATT_CUSTOMIZATION_STYLES,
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
    expect(root.style.getPropertyValue("--exowatt-accent")).not.toBe("");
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
