import { type OrgSignInStatus } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  orgStatus: null as unknown,
  start: vi.fn(),
  cancel: vi.fn(),
  noop: vi.fn(),
  openExternal: vi.fn(),
}));

vi.mock(import("../../env"), async (original) => ({ ...(await original()), isElectron: true }));
// The desktop app on its own server: sign-in finishes in one click.
vi.mock(import("../../environments/primary"), async (original) => ({
  ...(await original()),
  readPrimaryEnvironmentTarget: (() => ({ source: "desktop-managed" })) as never,
}));
vi.mock(import("../../localApi"), async (original) => ({
  ...(await original()),
  ensureLocalApi: (() => ({ shell: { openExternal: state.openExternal } })) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironment: (() => ({ environmentId: "primary" })) as never,
}));
vi.mock(import("../../state/orgSignIn"), async (original) => ({
  ...(await original()),
  orgSignInEnvironment: {
    status: () => state.orgStatus,
    start: "start",
    cancel: "cancel",
  } as never,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) =>
    command === "start" ? state.start : command === "cancel" ? state.cancel : state.noop) as never,
}));

import { SidebarMenu, SidebarProvider } from "../ui/sidebar";
import { SidebarP3Cloud } from "./SidebarP3Cloud";

const AUTHORIZE_URL =
  "https://p3cloud.apps.exowatt.com/api/auth/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A50123%2Fcallback";

const orgStatus = (fields: Partial<OrgSignInStatus>): OrgSignInStatus => ({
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
});

function setup(fields: Partial<OrgSignInStatus>) {
  state.orgStatus = Atom.make(AsyncResult.success(orgStatus(fields))).pipe(Atom.keepAlive);
  const waiting = orgStatus({ phase: "waiting", flow: "browser", verifyUrl: AUTHORIZE_URL });
  state.start.mockReset().mockResolvedValue(AsyncResult.success(waiting));
  state.cancel.mockReset().mockResolvedValue(AsyncResult.success(orgStatus({})));
  state.openExternal.mockReset().mockResolvedValue(undefined);
}

const row = () => (
  <SidebarProvider>
    <SidebarMenu>
      <SidebarP3Cloud />
    </SidebarMenu>
  </SidebarProvider>
);

it("starts the one-click sign-in from the row, in place, and opens the browser", async () => {
  setup({ phase: "signed-out" });
  await using screen = await render(row(), { router: "/" });

  await screen.getByRole("button", { name: /Click to connect to a P3 Cloud/ }).click();

  await vi.waitFor(() => expect(state.openExternal).toHaveBeenCalledWith(AUTHORIZE_URL));
  expect(state.start).toHaveBeenCalledWith({
    environmentId: "primary",
    input: { loopback: true },
  });
  expect(screen.router?.state.location.pathname).toBe("/");
});

it("says to finish in the browser, reopens it, and cancels from the row", async () => {
  setup({ phase: "waiting", flow: "browser", verifyUrl: AUTHORIZE_URL });
  await using screen = await render(row(), { router: "/" });

  const waiting = screen.getByRole("button", { name: /Finish in your browser/ });
  await expect.element(waiting).toBeVisible();
  await waiting.click();
  expect(state.openExternal).toHaveBeenCalledWith(AUTHORIZE_URL);

  await screen.getByRole("button", { name: "Cancel" }).click();
  await vi.waitFor(() => expect(state.cancel).toHaveBeenCalledTimes(1));
  expect(state.start).not.toHaveBeenCalled();
  expect(screen.router?.state.location.pathname).toBe("/");
});

it("starts the same sign-in from the collapsed rail's avatar", async () => {
  setup({ phase: "signed-out" });
  await using screen = await render(
    <SidebarProvider>
      <SidebarP3Cloud compact />
    </SidebarProvider>,
    { router: "/" },
  );

  await screen.getByRole("button", { name: /Click to connect to a P3 Cloud/ }).click();

  await vi.waitFor(() => expect(state.openExternal).toHaveBeenCalledWith(AUTHORIZE_URL));
  expect(screen.router?.state.location.pathname).toBe("/");
});
