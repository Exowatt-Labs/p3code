import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  emitThreadEvent,
  installFakeEnvironment,
  threadWithHistory,
  threadWithQuestion,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const isSlim = () =>
  document.querySelector("[data-chat-composer-surface]")?.hasAttribute("data-composer-slim");

// Its own file: it needs a desktop-wide window, which the other ChatView tests don't use.
it("the composer stays one slim row until a longer prompt, a narrow pane or a question needs the room", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("thread-slim-composer", 1);
  const asking = threadWithQuestion("thread-slim-composer", "Which file should change?");
  const [request] = asking.runtimeRequests ?? [];
  const question = asking.items.at(-1);
  if (!request || !question) throw new Error("threadWithQuestion has no question");
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText("Answer 0 for thread-slim-composer.")).toBeVisible();
  await vi.waitFor(() => expect(isSlim()).toBe(true));

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("first line{Shift>}{Enter}{/Shift}second line");
  await vi.waitFor(() => expect(isSlim()).toBe(false));
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await vi.waitFor(() => expect(isSlim()).toBe(true));

  // A pane narrower than the compact footer stacks too, and widening brings the slim row back.
  await page.viewport(860, 900);
  await vi.waitFor(() => expect(isSlim()).toBe(false));
  await page.viewport(1400, 900);
  await vi.waitFor(() => expect(isSlim()).toBe(true));

  // A question's answer takes the full composer.
  await emitThreadEvent(thread.id, { type: "turn-item.updated", payload: question });
  await emitThreadEvent(thread.id, { type: "runtime-request.updated", payload: request });
  await expect.element(page.getByText("Which file should change?")).toBeVisible();
  await vi.waitFor(() => expect(isSlim()).toBe(false));
});
