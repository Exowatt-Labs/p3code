import { renderToStaticMarkup } from "react-dom/server";
import { ClientSettingsSchema, DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  applyExowattCustomization,
  selectExowattCustomization,
} from "../exowatt-customize/exowattCustomize";
import { DraftHeroBackdrop } from "./DraftHeroBackdrop";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);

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

describe("DraftHeroBackdrop", () => {
  it("renders only while the new-thread hero is visible", () => {
    expect(renderToStaticMarkup(<DraftHeroBackdrop visible={false} />)).toBe("");

    const html = renderToStaticMarkup(<DraftHeroBackdrop visible />);
    expect(html).toContain('data-draft-hero-backdrop="true"');
  });

  it("renders responsive bundled artwork with theme-aware contrast", () => {
    const html = renderToStaticMarkup(<DraftHeroBackdrop visible />);

    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("bg-white");
    expect(html).toContain("dark:bg-black");
    expect(html).toContain("<img");
    expect(html).toContain("srcSet=");
    expect(html).toContain("object-cover object-bottom");
    expect(html).toContain("opacity-[0.35]");
    expect(html).toContain("dark:opacity-[0.45]");
    expect(html).toContain("rgb(255 255 255 / 0.92)");
    expect(html).toContain("rgb(0 0 0 / 0.85)");
    expect(html).toContain("radial-gradient");
    expect(html).toContain("linear-gradient");
    expect(html).not.toContain("<svg");
    expect(html).not.toContain("http://");
    expect(html).not.toContain("https://");
  });

  // The new-thread page mounts before client settings hydrate, and the
  // sunrise toggle is applied as a document attribute rather than by
  // unmounting the artwork, so every combination must render without throwing.
  it("mounts with empty, default, and toggled customization settings", () => {
    const fromEmptyFile = decodeClientSettings({});
    expect(selectExowattCustomization(fromEmptyFile)["exowatt.newThreadSunrise"]).toBe(true);

    for (const settings of [
      fromEmptyFile,
      DEFAULT_CLIENT_SETTINGS,
      { ...DEFAULT_CLIENT_SETTINGS, "exowatt.newThreadSunrise": false },
    ]) {
      const root = createRootStub();
      applyExowattCustomization(root, settings);
      expect(root.dataset.exowattNewThreadSunrise).toBe(
        settings["exowatt.newThreadSunrise"] ? "on" : "off",
      );
      expect(renderToStaticMarkup(<DraftHeroBackdrop visible />)).toContain(
        'data-draft-hero-artwork="true"',
      );
    }
  });
});
