import { describe, expect, it } from "vite-plus/test";

import { EXOWATT_DEFAULT_AGENTS_VIEW } from "./useExowattAgentsView";

describe("useExowattAgentsView", () => {
  it("opens /agents to the Command Center when the device has no preference", () => {
    expect(EXOWATT_DEFAULT_AGENTS_VIEW).toBe("command");
  });
});
