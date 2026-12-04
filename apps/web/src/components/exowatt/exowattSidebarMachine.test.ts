import { describe, expect, it } from "vite-plus/test";

import { marksThreadMachine } from "./exowattSidebarMachine";

describe("marksThreadMachine", () => {
  it("marks threads from another machine after the environment catalog is ready", () => {
    expect(marksThreadMachine("env-devbox", "env-mac", true)).toBe(true);
  });

  it("leaves this machine's threads unmarked", () => {
    expect(marksThreadMachine("env-mac", "env-mac", true)).toBe(false);
  });

  it("marks threads when the ready catalog has no primary environment", () => {
    expect(marksThreadMachine("env-devbox", null, true)).toBe(true);
  });

  it("marks nothing before the environment catalog is ready", () => {
    expect(marksThreadMachine("env-devbox", null, false)).toBe(false);
  });
});
