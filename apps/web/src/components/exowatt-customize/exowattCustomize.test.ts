import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { applyExowattCustomization, EXOWATT_CUSTOMIZATION_STYLES } from "./exowattCustomize";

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
});
