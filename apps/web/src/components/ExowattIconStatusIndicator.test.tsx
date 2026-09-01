import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import {
  EXOWATT_STATUS_LIGHTS,
  ExowattIconStatusIndicator,
  resolveExowattSubagentStatus,
  resolveExowattThreadStatus,
} from "./ExowattIconStatusIndicator";

describe("EXOWATT_STATUS_LIGHTS", () => {
  it.each([
    ["running", "bg-blue-500", true],
    ["completed", "bg-emerald-500", false],
    ["failed", "bg-red-500", false],
    ["cancelled", "bg-amber-500", false],
    ["idle", "bg-muted-foreground/50", false],
  ] as const)("maps %s to the expected color and pulse", (status, dotClass, pulse) => {
    expect(EXOWATT_STATUS_LIGHTS[status]).toMatchObject({ dotClass, pulse });
  });

  it("renders an accessible reduced-motion-aware running light", () => {
    const markup = renderToStaticMarkup(
      <ExowattIconStatusIndicator status="running">
        <span>icon</span>
      </ExowattIconStatusIndicator>,
    );

    expect(markup).toContain('aria-label="Status: Running"');
    expect(markup).toContain("block shrink-0");
    expect(markup).toContain("animate-status-pulse");
    expect(markup).toContain("motion-reduce:animate-none");
  });
});

describe("resolveExowattSubagentStatus", () => {
  it.each([
    ["running", "running"],
    ["completed", "completed"],
    ["failed", "failed"],
    ["cancelled", "cancelled"],
    ["interrupted", "cancelled"],
    ["pending", "idle"],
    ["waiting", "idle"],
    ["idle", "idle"],
  ] as const)("maps %s to %s", (status, expected) => {
    expect(resolveExowattSubagentStatus(status)).toBe(expected);
  });
});

describe("resolveExowattThreadStatus", () => {
  it.each([
    ["working", "running", "running"],
    ["ready", "completed", "completed"],
    ["ready", "error", "failed"],
    ["failed", "completed", "failed"],
    ["ready", "interrupted", "idle"],
    ["ready", null, "idle"],
  ] as const)("maps %s with %s latest turn to %s", (sidebarStatus, latestTurnState, expected) => {
    expect(resolveExowattThreadStatus({ sidebarStatus, latestTurnState })).toBe(expected);
  });
});
