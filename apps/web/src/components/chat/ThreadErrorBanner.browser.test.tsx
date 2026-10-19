import "../../index.css";

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { ThreadErrorBanner } from "./ThreadErrorBanner";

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

const expandButton = () =>
  Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent === "Show full error" || button.textContent === "Show less",
  ) ?? null;

// exowatt: #72 long gateway/model errors stay readable in full instead of being clamped for good.
it("offers to expand long errors instead of clamping them for good", async () => {
  const longError = `Phi model request failed (exowatt/fable): 400: ${"tools.0.custom.strict: Extra inputs are not permitted. ".repeat(6)}`;
  await act(async () => root.render(<ThreadErrorBanner error={longError} />));

  const button = expandButton();
  expect(button).not.toBeNull();
  expect(button?.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector(".line-clamp-3")?.textContent).toBe(longError);

  await act(async () => button?.click());
  expect(expandButton()?.getAttribute("aria-expanded")).toBe("true");
  expect(container.querySelector(".line-clamp-3")).toBeNull();
  expect(container.textContent).toContain(longError);

  await act(async () => root.render(<ThreadErrorBanner error="Aborted" />));
  expect(expandButton()).toBeNull();
});
