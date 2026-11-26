import { expect, it } from "vite-plus/test";
import { cdp } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { Menu, MenuCheckboxItem, MenuPopup, MenuTrigger } from "./menu";
import { Switch } from "./switch";

// Every duration and delay of the thumbs' transitions, the menu switch's as well as the switch's.
const thumbTimings = () =>
  Array.from(
    document.querySelectorAll<HTMLElement>(
      "[data-slot=switch-thumb], [data-slot=menu-checkbox-item] span span",
    ),
    (thumb) => {
      const style = getComputedStyle(thumb);
      return `${style.transitionDuration} / ${style.transitionDelay}`;
    },
  );

it("switch thumbs slide on the shared timing, and at once under reduced motion", async () => {
  await using _screen = await render(
    <>
      <Switch aria-label="Notify" />
      <Menu open>
        <MenuTrigger>Options</MenuTrigger>
        <MenuPopup>
          <MenuCheckboxItem variant="switch" checked>
            Pinned
          </MenuCheckboxItem>
        </MenuPopup>
      </Menu>
    </>,
  );
  await expect.poll(() => thumbTimings().length).toBe(2);
  expect(thumbTimings()).toEqual(Array(2).fill("0.15s, 0.15s, 0.12s, 0.15s / 0s, 0s, 0.12s, 0s"));

  const session = cdp();
  await session.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  try {
    expect(thumbTimings()).toEqual(Array(2).fill("0s, 0s, 0s, 0s / 0s, 0s, 0s, 0s"));
  } finally {
    await session.send("Emulation.setEmulatedMedia", { features: [] });
  }
});
