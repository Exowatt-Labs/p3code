import { describe, expect, it } from "vite-plus/test";

import { AGENT_STATUS_PRESENTATION, agentStatusAriaLabel } from "./agentStatusPresentation";

describe("AGENT_STATUS_PRESENTATION", () => {
  it.each([
    ["running", "Running", "bg-info"],
    ["waiting", "Waiting · needs input", "bg-warning"],
    ["completed", "Completed", "bg-success"],
    ["failed", "Failed", "bg-destructive"],
    ["cancelled", "Cancelled", "bg-muted-foreground/60"],
    ["interrupted", "Interrupted", "bg-muted-foreground/60"],
  ] as const)("presents %s with a visible semantic status", (status, label, dotClass) => {
    expect(AGENT_STATUS_PRESENTATION[status]).toEqual({ label, dotClass });
    expect(agentStatusAriaLabel(status)).toBe(`Status: ${label}`);
  });
});
