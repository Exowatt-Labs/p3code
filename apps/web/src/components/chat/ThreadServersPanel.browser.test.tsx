import { EnvironmentId, ThreadId, type DiscoveredLocalServer } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

vi.mock(import("../../portDiscoveryState"), async (importOriginal) => ({
  ...(await importOriginal()),
  useThreadDiscoveredPorts: () =>
    Array.from(
      { length: 10 },
      (_, index) =>
        ({
          pid: index,
          port: 3000 + index,
          url: `http://localhost:${3000 + index}`,
          terminal: null,
          processName: "node",
        }) as DiscoveredLocalServer,
    ),
}));

import { render } from "../../../test/render";
import { ThreadServersPanel } from "./ThreadServersPanel";

const panel = (threadId: string) => (
  <ThreadServersPanel
    environmentId={EnvironmentId.make("env")}
    threadId={ThreadId.make(threadId)}
  />
);

it("pages ports three at a time, collapses back, and resets on thread switch", async () => {
  await using screen = await render(panel("a"));
  const count = (selector: string) => screen.container.querySelectorAll(selector).length;
  const expectRows = (rows: number) => vi.waitFor(() => expect(count("li")).toBe(rows));

  await expectRows(3);
  await expect
    .element(page.getByRole("button", { name: "node on localhost:3000, started by the agent" }))
    .toBeVisible();
  await page.getByRole("button", { name: "Show 3 more" }).click();
  await expectRows(6);
  await page.getByRole("button", { name: "Show 3 more" }).click();
  await expectRows(9);
  await page.getByRole("button", { name: "Show 1 more" }).click();
  await expectRows(10);
  await page.getByRole("button", { name: "Show less" }).click();
  await expectRows(3);

  await page.getByRole("button", { name: "Show 3 more" }).click();
  await expectRows(6);
  await screen.rerender(panel("b"));
  await expectRows(3);
  await screen.rerender(panel("a"));
  await expectRows(3);
});
