import type { ExowattFluxbotsAttentionItem, ExowattFluxbotsBot } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const BOTS: ExowattFluxbotsBot[] = [
  { id: "bot-olive", name: "Olive", handle: "olive", ownerName: null, status: "idle" },
  { id: "bot-parts", name: "Parts Tracker", handle: null, ownerName: null, status: "working" },
  { id: "bot-other", name: "Unpinned", handle: null, ownerName: null, status: "idle" },
];
const ATTENTION: ExowattFluxbotsAttentionItem[] = [
  { botId: "bot-parts", kind: "ask", threadId: null, summary: null, since: "2026-11-24T00:00:00Z" },
];

// Pinned in this order: the section follows pin order, not the bot list's.
vi.mock(import("../../hooks/useSettings"), async (original) => {
  const settings = {
    "exowatt.fluxbotsSidebar": true,
    "exowatt.fluxbotsPinnedBots": ["bot-parts", "bot-olive"],
  };
  return {
    ...(await original()),
    useClientSettings: ((select: (value: typeof settings) => unknown) => select(settings)) as never,
    updateClientSettings: (() => undefined) as never,
  };
});
vi.mock(import("../../hooks/useExowattFluxbots"), () => ({
  useExowattFluxbotsStatus: (() => ({
    environmentId: "local",
    status: { configured: true },
    error: null,
    isPending: false,
    refresh: () => undefined,
  })) as never,
}));
vi.mock(import("../../state/exowattFluxbots"), () => ({
  exowattFluxbotsEnvironment: {
    bots: (() => "bots") as never,
    attention: (() => "attention") as never,
  } as never,
}));
vi.mock(import("../../state/query"), () => ({
  useEnvironmentQuery: ((atom: string | null) => ({
    data: atom === "bots" ? BOTS : atom === "attention" ? { items: ATTENTION } : null,
    error: null,
    isPending: false,
  })) as never,
}));

import { SidebarProvider } from "../ui/sidebar";
import { ExowattSidebarBots } from "./ExowattSidebarBots";

describe("pinned FluxBots", () => {
  it("shows each as an avatar row linking to its chat", async () => {
    await using screen = await render(
      <SidebarProvider>
        <ExowattSidebarBots />
      </SidebarProvider>,
    );
    const links = screen.getByRole("link").all();
    expect(links.map((link) => link.element().getAttribute("href"))).toEqual([
      "/bots/bot-parts",
      "/bots/bot-olive",
    ]);
    // The avatar shows the bot's initials and carries its status dot.
    expect(links[0]!.element().textContent).toContain("PT");
    expect(links[0]!.element().querySelector('[aria-label="working"]')).not.toBeNull();
    expect(links[1]!.element().querySelector('[aria-label="idle"]')).not.toBeNull();
  });
});
