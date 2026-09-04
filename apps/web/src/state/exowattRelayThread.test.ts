import type { ModelSelection } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { isRelayThread } from "./exowattRelayThread";

const selection = (options?: ModelSelection["options"]): ModelSelection =>
  ({ instanceId: "phi", ...(options ? { options } : {}) }) as unknown as ModelSelection;

describe("isRelayThread", () => {
  it("is true only for the relay agent profile", () => {
    expect(
      isRelayThread({ modelSelection: selection([{ id: "agentProfile", value: "relay" }]) }),
    ).toBe(true);
    expect(
      isRelayThread({ modelSelection: selection([{ id: "agentProfile", value: "standard" }]) }),
    ).toBe(false);
    expect(isRelayThread({ modelSelection: selection() })).toBe(false);
    expect(isRelayThread({ modelSelection: null })).toBe(false);
  });
});
