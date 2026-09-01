import type { EnvironmentId } from "@t3tools/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("../ProjectFavicon", () => ({
  ProjectFavicon: ({ className }: { className?: string }) => (
    <span data-testid="favicon" className={className} />
  ),
}));

import { ExowattSidebarThreadIcon } from "./ExowattSidebarThreadIcon";

const environmentId = "env-1" as EnvironmentId;

describe("ExowattSidebarThreadIcon", () => {
  it("renders the project icon with a running light for working threads", () => {
    const html = renderToStaticMarkup(
      <ExowattSidebarThreadIcon
        thread={{
          environmentId,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          session: null,
          backgroundLiveness: "working",
          latestTurn: null,
        }}
        projectCwd="/tmp/project"
        faviconPath={null}
      />,
    );

    expect(html).toContain('data-testid="favicon"');
    expect(html).toContain('data-status-light="running"');
    expect(html).toContain("animate-status-pulse");
  });

  it("renders a completed light once the last turn finished", () => {
    const html = renderToStaticMarkup(
      <ExowattSidebarThreadIcon
        thread={{
          environmentId,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          session: null,
          backgroundLiveness: null,
          latestTurn: {
            state: "completed",
            requestedAt: "2026-09-01T00:00:00.000Z",
            startedAt: "2026-09-01T00:00:00.000Z",
            completedAt: "2026-09-01T00:01:00.000Z",
          } as never,
        }}
        projectCwd={null}
        faviconPath={undefined}
      />,
    );

    expect(html).toContain('data-status-light="completed"');
    expect(html).not.toContain("animate-status-pulse");
  });
});
