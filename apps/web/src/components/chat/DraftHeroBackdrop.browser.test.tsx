import { ClientSettingsSchema, DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  applyExowattCustomization,
  selectExowattCustomization,
} from "../exowatt-customize/exowattCustomize";
import { render } from "../../../test/render";
import { DraftHeroBackdrop } from "./DraftHeroBackdrop";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);

describe("DraftHeroBackdrop", () => {
  it("renders only while the new-thread hero is visible", async () => {
    await using screen = await render(<DraftHeroBackdrop visible={false} />);
    expect(screen.container.innerHTML).toBe("");

    await screen.rerender(<DraftHeroBackdrop visible />);
    expect(screen.container.querySelector('[data-draft-hero-backdrop="true"]')).not.toBeNull();
  });

  it("renders responsive bundled vector artwork with theme-aware contrast", async () => {
    await using screen = await render(<DraftHeroBackdrop visible />);
    const { container } = screen;
    const backdrop = container.querySelector<HTMLElement>('[data-draft-hero-backdrop="true"]')!;
    const artwork = backdrop.querySelector("img");

    expect(backdrop.getAttribute("aria-hidden")).toBe("true");
    expect(backdrop.classList).toContain("bg-white");
    expect(backdrop.classList).toContain("dark:bg-black");
    expect(artwork).not.toBeNull();
    for (const className of [
      "object-cover",
      "object-right-bottom",
      "opacity-72",
      "dark:opacity-78",
    ]) {
      expect(artwork!.classList).toContain(className);
    }
    expect(artwork!.hasAttribute("srcset")).toBe(false);
    const html = container.innerHTML;
    expect(html).not.toContain("radial-gradient");
    expect(html).not.toContain("mask-image");
    expect(container.querySelector("svg")).toBeNull();
    // The test server may serve the bundled asset under an absolute URL, so
    // check the origin rather than the scheme.
    const src = artwork!.getAttribute("src") ?? "";
    expect(src).not.toBe("");
    expect(new URL(src, location.href).origin).toBe(location.origin);
  });

  // The new-thread page mounts before client settings hydrate, and the
  // sunrise toggle is applied as a document attribute rather than by
  // unmounting the artwork, so every combination must render without throwing.
  it("mounts with empty, default, and toggled customization settings", async () => {
    const fromEmptyFile = decodeClientSettings({});
    expect(selectExowattCustomization(fromEmptyFile)["exowatt.newThreadSunrise"]).toBe(true);

    for (const settings of [
      fromEmptyFile,
      DEFAULT_CLIENT_SETTINGS,
      { ...DEFAULT_CLIENT_SETTINGS, "exowatt.newThreadSunrise": false },
    ]) {
      const settingsRoot = document.createElement("div");
      applyExowattCustomization(settingsRoot, settings);
      expect(settingsRoot.dataset.exowattNewThreadSunrise).toBe(
        settings["exowatt.newThreadSunrise"] ? "on" : "off",
      );
      await using screen = await render(<DraftHeroBackdrop visible />);
      expect(screen.container.querySelector('[data-draft-hero-artwork="true"]')).not.toBeNull();
    }
  });
});
