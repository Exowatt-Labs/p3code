import { describe, expect, it } from "vite-plus/test";

import { marksThreadMachine } from "./exowattSidebarMachine";

describe("marksThreadMachine", () => {
  it("marks threads from another machine", () => {
    expect(marksThreadMachine("env-devbox", "env-mac")).toBe(true);
  });

  it("leaves this machine's threads unmarked", () => {
    expect(marksThreadMachine("env-mac", "env-mac")).toBe(false);
  });

  it("marks nothing while the primary environment is unknown", () => {
    expect(marksThreadMachine("env-devbox", null)).toBe(false);
  });
});
