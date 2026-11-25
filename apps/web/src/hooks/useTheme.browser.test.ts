import { expect, it, vi } from "vite-plus/test";

import { setTheme, subscribeRenderedAppearance } from "./useTheme";

const root = document.documentElement;

// A view transition whose update runs only when the test says, as a real one runs a frame later.
function deferViewTransitions() {
  const updates: Array<() => void> = [];
  const spy = vi.spyOn(document, "startViewTransition").mockImplementation((update) => {
    const finished = new Promise<void>((resolve) => {
      updates.push(() => {
        if (typeof update === "function") void update();
        resolve();
      });
    });
    return { finished, ready: finished, updateCallbackDone: finished } as ViewTransition;
  });
  return {
    runUpdates: () => {
      for (const update of updates.splice(0)) update();
    },
    [Symbol.dispose]: () => spy.mockRestore(),
  };
}

it("ends on the last theme picked when picks land mid-crossfade", async () => {
  using transitions = deferViewTransitions();
  const { runUpdates } = transitions;
  setTheme("dark");
  runUpdates();
  expect(root.dataset.themeId).toBeUndefined();

  // Back to the theme on screen before the first crossfade has applied its pick.
  setTheme("clonk");
  setTheme("dark");
  runUpdates();
  expect(root.dataset.themeId).toBeUndefined();

  setTheme("clonk");
  setTheme("dark");
  setTheme("clonk");
  runUpdates();
  expect(root.dataset.themeId).toBe("clonk");
  await vi.waitFor(() => expect(root.hasAttribute("data-theme-transition")).toBe(false));
});

it("tells subscribers about a crossfaded pick once its colors are on the page", async () => {
  using transitions = deferViewTransitions();
  setTheme("dark");
  transitions.runUpdates();
  // What a subscriber reads back from the page when told, as previews that copy the palette do.
  const seen: Array<string | undefined> = [];
  const unsubscribe = subscribeRenderedAppearance(() => seen.push(root.dataset.themeId));
  try {
    setTheme("clonk");
    expect(seen).toEqual([]);
    transitions.runUpdates();
    expect(seen).toEqual(["clonk"]);
  } finally {
    unsubscribe();
  }
  await vi.waitFor(() => expect(root.hasAttribute("data-theme-transition")).toBe(false));
});
