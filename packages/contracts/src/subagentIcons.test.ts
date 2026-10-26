import { describe, expect, it } from "vite-plus/test";

import { fallbackSubagentIconName } from "./subagentIcons.ts";

describe("fallbackSubagentIconName", () => {
  it.each([
    ["Research current provider behavior", "search"],
    ["Implement the TypeScript API", "code-2"],
    ["Run tests and verify coverage", "flask-conical"],
    ["Deploy the service to cloud infrastructure", "cloud"],
    ["Design the Agents panel UX", "palette"],
  ] as const)("maps %s to %s", (context, expected) => {
    expect(fallbackSubagentIconName(context)).toBe(expected);
  });

  it("is deterministic and avoids the generic robot fallback", () => {
    const first = fallbackSubagentIconName("Handle an unusual responsibility");
    expect(fallbackSubagentIconName("Handle an unusual responsibility")).toBe(first);
    expect(first).not.toBe("bot");
  });
});
