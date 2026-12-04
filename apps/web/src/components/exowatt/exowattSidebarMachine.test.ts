import { describe, expect, it } from "vite-plus/test";

import { marksThreadMachine } from "./exowattSidebarMachine";

describe("marksThreadMachine", () => {
  it("marks environments that are not the client's host after the catalog is ready", () => {
    expect(marksThreadMachine(false, true)).toBe(true);
  });

  it("leaves the client's host unmarked even without a primary connection", () => {
    expect(marksThreadMachine(true, true)).toBe(false);
  });

  it("marks nothing before the environment catalog is ready", () => {
    expect(marksThreadMachine(false, false)).toBe(false);
  });
});
