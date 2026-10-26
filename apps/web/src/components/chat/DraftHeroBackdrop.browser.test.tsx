import { ClientSettingsSchema, DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  applyExowattCustomization,
  selectExowattCustomization,
} from "../exowatt-customize/exowattCustomize";
import { DraftHeroBackdrop } from "./DraftHeroBackdrop";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function renderBackdrop(visible: boolean) {
  await act(async () => root.render(<DraftHeroBackdrop visible={visible} />));
}

describe("DraftHeroBackdrop", () => {
  it("renders only while the new-thread hero is visible", async () => {
    await renderBackdrop(false);
    expect(container.innerHTML).toBe("");

    await renderBackdrop(true);
    expect(container.querySelector('[data-draft-hero-backdrop="true"]')).not.toBeNull();
  });

  it("renders responsive bundled vector artwork with theme-aware contrast", async () => {
    await renderBackdrop(true);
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
      await act(async () => root.unmount());
      root = createRoot(container);
      await renderBackdrop(true);
      expect(container.querySelector('[data-draft-hero-artwork="true"]')).not.toBeNull();
    }
  });
});
