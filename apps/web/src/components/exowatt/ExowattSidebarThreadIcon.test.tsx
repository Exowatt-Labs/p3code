import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import {
  ExowattSidebarThreadIcon,
  resolveExowattSidebarThreadIconName,
} from "./ExowattSidebarThreadIcon";

const idleThread = {
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  session: null,
  backgroundLiveness: null,
  latestTurn: null,
} as const;

describe("resolveExowattSidebarThreadIconName", () => {
  it("prefers the persisted Luna selection over any title heuristic", () => {
    expect(
      resolveExowattSidebarThreadIconName({ icon: "database", title: "Fix the login bug" }),
    ).toBe("database");
  });

  it("falls back to the semantic subagent rule set while no icon is stored", () => {
    expect(resolveExowattSidebarThreadIconName({ icon: null, title: "Fix the login bug" })).toBe(
      "bug",
    );
    expect(
      resolveExowattSidebarThreadIconName({ icon: undefined, title: "Design a new palette" }),
    ).toBe("palette");
  });

  it("is deterministic for titles without a semantic match", () => {
    const first = resolveExowattSidebarThreadIconName({ icon: null, title: "Quarterly planning" });
    const second = resolveExowattSidebarThreadIconName({
      icon: null,
      title: "Quarterly planning",
    });
    expect(first).toBe(second);
    expect(first).not.toBeNull();
  });

  it("renders the generic chat glyph for untitled threads", () => {
    expect(resolveExowattSidebarThreadIconName({ icon: null, title: "New thread" })).toBeNull();
    expect(resolveExowattSidebarThreadIconName({ icon: null, title: "   " })).toBeNull();
  });
});

describe("ExowattSidebarThreadIcon", () => {
  it("renders the selected Lucide icon with a running light for working threads", () => {
    const html = renderToStaticMarkup(
      <ExowattSidebarThreadIcon
        thread={{
          ...idleThread,
          backgroundLiveness: "working",
          title: "Harden auth",
          icon: "shield-check",
        }}
      />,
    );

    expect(html).toContain('data-exowatt-sidebar-thread-icon="shield-check"');
    expect(html).toContain('data-exowatt-sidebar-thread-icon-source="selected"');
    expect(html).toContain("lucide-shield-check");
    expect(html).toContain('data-status-light="running"');
    expect(html).toContain("animate-status-pulse");
  });

  it("shows the semantic fallback until the Luna result lands", () => {
    const html = renderToStaticMarkup(
      <ExowattSidebarThreadIcon
        thread={{
          ...idleThread,
          title: "Investigate flaky tests",
          icon: null,
          latestTurn: {
            state: "completed",
            requestedAt: "2026-09-01T00:00:00.000Z",
            startedAt: "2026-09-01T00:00:00.000Z",
            completedAt: "2026-09-01T00:01:00.000Z",
          } as never,
        }}
      />,
    );

    expect(html).toContain('data-exowatt-sidebar-thread-icon="flask-conical"');
    expect(html).toContain('data-exowatt-sidebar-thread-icon-source="fallback"');
    expect(html).toContain('data-status-light="completed"');
    expect(html).not.toContain("animate-status-pulse");
  });

  it("renders distinct icons for threads in the same project", () => {
    const render = (title: string, icon: "bug" | "palette") =>
      renderToStaticMarkup(<ExowattSidebarThreadIcon thread={{ ...idleThread, title, icon }} />);

    expect(render("Fix crash", "bug")).toContain("lucide-bug");
    expect(render("Theme pass", "palette")).toContain("lucide-palette");
  });

  it("uses the generic chat glyph for a brand-new untitled thread", () => {
    const html = renderToStaticMarkup(
      <ExowattSidebarThreadIcon thread={{ ...idleThread, title: "New thread", icon: undefined }} />,
    );

    expect(html).toContain('data-exowatt-sidebar-thread-icon="default"');
    expect(html).toContain('data-exowatt-sidebar-thread-icon-source="default"');
    expect(html).toContain("lucide-message-square");
  });
});
