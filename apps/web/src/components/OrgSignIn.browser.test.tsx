import { OrgSignInError, type OrgSignInStatus } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";

const state = vi.hoisted(() => ({
  orgStatus: null as unknown,
  start: vi.fn(),
  noop: vi.fn(),
}));

vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironment: (() => ({ environmentId: "primary" })) as never,
}));
vi.mock(import("../state/orgSignIn"), async (original) => ({
  ...(await original()),
  orgSignInEnvironment: { status: () => state.orgStatus, start: "start" } as never,
}));
vi.mock(import("../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => (command === "start" ? state.start : state.noop)) as never,
}));

import { OrgSignInCard } from "./OrgSignIn";

const VERIFY_URL =
  "https://p3cloud.apps.exowatt.com/device?user_code=WDJB-MJHT&return_to=%2Fdevice%2Fapproved%3Fsource%3Dp3-code";

function setup(fields: Partial<OrgSignInStatus>) {
  const status: OrgSignInStatus = {
    phase: "signed-out",
    organization: "Exowatt",
    userCode: null,
    verifyUrl: null,
    expiresAt: null,
    person: null,
    tier: null,
    modelCount: null,
    message: null,
    progress: null,
    error: null,
    lastSyncedAt: null,
    ...fields,
  };
  state.orgStatus = Atom.make(AsyncResult.success(status)).pipe(Atom.keepAlive);
  state.start.mockReset();
  state.noop.mockReset().mockResolvedValue(AsyncResult.success(status));
}

const startFailure = (reason: string) =>
  AsyncResult.failure(Cause.fail(new OrgSignInError({ operation: "start", reason })));

it("shows the sign-in link to open or copy while waiting for the browser", async () => {
  setup({ phase: "waiting", userCode: "WDJB-MJHT", verifyUrl: VERIFY_URL });
  await using screen = await render(<OrgSignInCard />);
  using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);

  await expect.element(screen.getByText(VERIFY_URL)).toBeVisible();
  await screen.getByRole("button", { name: "Copy link" }).click();

  await expect.element(screen.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(write).toHaveBeenCalledWith(VERIFY_URL);
});

it("explains a sign-in server it cannot reach and keeps the server's own reasons", async () => {
  setup({ phase: "signed-out" });
  await using screen = await render(<OrgSignInCard />);
  state.start
    .mockResolvedValueOnce(startFailure("The sign-in was denied."))
    .mockResolvedValueOnce(startFailure("The operation was aborted due to timeout"))
    .mockResolvedValueOnce(startFailure("fetch failed"));

  await screen.getByRole("button", { name: "Sign in with Exowatt" }).click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("The sign-in was denied.");

  await screen.getByRole("button", { name: "Sign in with Exowatt" }).click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("P3 couldn't reach Exowatt's sign-in server.");
  expect(screen.container.textContent).not.toContain("aborted due to timeout");

  await screen.getByRole("button", { name: "Try again" }).click();
  await expect.element(screen.getByRole("button", { name: "Try again" })).toBeVisible();
  expect(state.start).toHaveBeenCalledTimes(3);
  expect(screen.container.textContent).not.toContain("fetch failed");
});

it("offers a code instead while the browser signs in on its own", async () => {
  const authorizeUrl =
    "https://p3cloud.apps.exowatt.com/api/auth/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A50123%2Fcallback";
  setup({ phase: "waiting", flow: "browser", verifyUrl: authorizeUrl });
  await using screen = await render(<OrgSignInCard />);
  state.start.mockResolvedValueOnce(AsyncResult.success({ phase: "waiting", verifyUrl: null }));

  await expect
    .element(screen.getByText("Finish signing in with Exowatt in your browser.", { exact: false }))
    .toBeVisible();
  expect(screen.container.textContent).not.toContain("Check that it shows this code");
  await screen.getByRole("button", { name: "Use a code instead" }).click();

  expect(state.start).toHaveBeenCalledWith({
    environmentId: "primary",
    input: { loopback: false },
  });
});
