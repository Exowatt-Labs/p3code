import type { DesktopBridge, DesktopUpdateState, OrgSignInStatus } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { toastManager } from "../ui/toast";
import { resolveSidebarUpdateControlState, SidebarUpdatePill } from "./SidebarUpdatePill";
import type { UpdateEverythingRow } from "./updateEverything.logic";

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    version: 0,
    isElectron: true,
    update: null as DesktopUpdateState | null,
    hasUpdates: false,
    rows: [] as ReadonlyArray<UpdateEverythingRow>,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    notify: () => {
      mocks.version += 1;
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("../../state/desktopUpdate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/desktopUpdate")>()),
  useDesktopUpdateState: (await import("react")).useSyncExternalStore.bind(
    null,
    mocks.subscribe,
    () => mocks.update,
  ),
}));
vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../env")>()),
  get isElectron() {
    return mocks.isElectron;
  },
}));
// exowatt: the P3 Cloud sign-in the check also refreshes.
const org = vi.hoisted(() => ({
  status: null as unknown,
  refresh: vi.fn(),
  noop: vi.fn(),
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironment: (() => ({ environmentId: "primary" })) as never,
}));
vi.mock(import("../../state/orgSignIn"), async (original) => ({
  ...(await original()),
  orgSignInEnvironment: { status: () => org.status, refresh: "refresh" } as never,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => (command === "refresh" ? org.refresh : org.noop)) as never,
}));
vi.mock("./useUpdateEverything", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useUpdateEverything: () => {
      useSyncExternalStore(mocks.subscribe, () => mocks.version);
      return {
        hasUpdates: mocks.hasUpdates,
        summary: "Update everything",
        version: null,
        providerCount: 0,
        rows: mocks.rows,
        machines: [],
        restarts: [],
      };
    },
  };
});

function nightlyUpdate(releaseNotes: DesktopUpdateState["releaseNotes"]): DesktopUpdateState {
  return {
    enabled: true,
    status: "available",
    channel: "nightly",
    currentVersion: "0.0.50-nightly.1",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: "0.0.50-nightly.2",
    downloadedVersion: null,
    releaseNotes,
    omittedReleaseCount: 0,
    downloadPercent: null,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: false,
  };
}

function setup(
  update: DesktopUpdateState | null,
  {
    isElectron = true,
    hasUpdates = false,
    orgPhase = null,
    rows = [],
  }: {
    isElectron?: boolean;
    hasUpdates?: boolean;
    orgPhase?: OrgSignInStatus["phase"] | null;
    rows?: ReadonlyArray<UpdateEverythingRow>;
  } = {},
) {
  mocks.isElectron = isElectron;
  mocks.update = update;
  mocks.hasUpdates = hasUpdates;
  mocks.rows = rows;
  org.status =
    orgPhase === null
      ? null
      : Atom.make(AsyncResult.success(orgStatus({ phase: orgPhase }))).pipe(Atom.keepAlive);
  org.refresh.mockReset().mockResolvedValue(AsyncResult.success(orgStatus({ phase: "ready" })));
  org.noop.mockReset();
}

function orgStatus(fields: Partial<OrgSignInStatus>): OrgSignInStatus {
  return {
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
}

/** A desktop bridge whose update check reports P3 Code up to date. */
function withDesktopBridge(state: DesktopUpdateState) {
  const previous = window.desktopBridge;
  const checkForUpdate = vi.fn().mockResolvedValue({ checked: true, state });
  window.desktopBridge = { checkForUpdate } as unknown as DesktopBridge;
  return {
    checkForUpdate,
    [Symbol.dispose]: () => {
      if (previous) window.desktopBridge = previous;
      else delete window.desktopBridge;
    },
  };
}

describe("SidebarUpdatePill update everything", () => {
  it("checks this app too when it has no update on offer", async () => {
    const upToDate: DesktopUpdateState = {
      ...nightlyUpdate([]),
      status: "up-to-date",
      availableVersion: null,
    };
    const checkForUpdate = vi.fn(async () => ({ checked: true, state: upToDate }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(upToDate, { hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkForUpdate).toHaveBeenCalledOnce();
  });

  it("avoids an empty 0-machine table and disables Update when only skipped machines remain", async () => {
    setup(null, {
      hasUpdates: true,
      rows: [
        {
          environmentId: null,
          label: "Remote box",
          app: null,
          skipped: "not connected",
          providers: [],
        },
      ],
    });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByText("Nothing to update")).toBeVisible();
    await expect.element(page.getByText("1 skipped")).toBeVisible();
    await expect.element(page.getByText("Update 0 machines?")).not.toBeInTheDocument();
    await expect.element(page.getByRole("table")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Update", exact: true })).toBeDisabled();
  });

  it("still surfaces the update button for remote or provider updates when desktop updates are disabled", async () => {
    const disabled: DesktopUpdateState = {
      ...nightlyUpdate([]),
      enabled: false,
      status: "disabled",
      availableVersion: null,
      message: "Automatic updates on Linux require the AppImage or the .deb package.",
    };
    const checkForUpdate = vi.fn(async () => ({ checked: false, state: disabled }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(disabled, { isElectron: true, hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);

    const button = screen.getByRole("button", { name: "Update everything" });
    await expect.element(button).toBeVisible();
    await userEvent.click(button);

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkForUpdate).not.toHaveBeenCalled();
  });
});

// exowatt: P3's Homebrew updater control (one-click restart, force-check, P3 wording).
const baseState: DesktopUpdateState = {
  enabled: true,
  status: "idle",
  channel: "latest",
  currentVersion: "1.0.0",
  hostArch: "arm64",
  appArch: "arm64",
  runningUnderArm64Translation: false,
  availableVersion: null,
  downloadedVersion: null,
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
};

function resolve(state: DesktopUpdateState, showCheckIcon = false) {
  return resolveSidebarUpdateControlState({
    state,
    showCheckIcon,
    isActionPending: false,
  });
}

describe("sidebar updater control", () => {
  it("keeps the updater check control clickable when idle", () => {
    expect(resolve(baseState)).toMatchObject({
      action: "none",
      cursorClass: "cursor-pointer",
      disabled: false,
      tooltip: "Check for updates",
    });
  });

  it("shows clear up-to-date feedback while keeping force-check available", () => {
    expect(resolve({ ...baseState, status: "up-to-date" })).toMatchObject({
      cursorClass: "cursor-pointer",
      disabled: false,
      tooltip: "P3 Code is up to date. Check again",
    });
  });

  it("shows a loading state without a misleading not-allowed cursor", () => {
    expect(resolve({ ...baseState, status: "checking" }, true)).toMatchObject({
      cursorClass: "cursor-wait",
      disabled: true,
      iconStatus: "checking",
      tooltip: "Checking for updates…",
    });
  });

  it("shows the one-click install action when an update is available", () => {
    expect(
      resolve({
        ...baseState,
        status: "downloaded",
        availableVersion: "1.1.0",
        downloadedVersion: "1.1.0",
        downloadPercent: 100,
      }),
    ).toMatchObject({
      action: "install",
      cursorClass: "cursor-pointer",
      disabled: false,
      iconStatus: "downloaded",
      tooltip: "Update 1.1.0 is ready. Restart to update.",
    });
  });

  it("keeps recovered errors actionable through force-check", () => {
    const message = "The Exowatt Homebrew tap could not be updated.";
    expect(
      resolve({
        ...baseState,
        status: "error",
        message,
        errorContext: "install",
        canRetry: true,
      }),
    ).toMatchObject({
      action: "none",
      cursorClass: "cursor-pointer",
      disabled: false,
      iconStatus: "error",
      tooltip: message,
    });
  });

  it("uses not-allowed only when updater prerequisites are unavailable, and says why", () => {
    expect(resolve({ ...baseState, enabled: false, status: "disabled" })).toMatchObject({
      cursorClass: "cursor-not-allowed",
      disabled: true,
      tooltip: "Updates unavailable",
      idleTooltip: {
        title: "Updates unavailable",
        detail: "Automatic updates are not available in this build.",
      },
    });
  });

  it("labels the rendered control with P3's up-to-date wording", async () => {
    setup({ ...baseState, status: "up-to-date" });
    await using screen = await render(<SidebarUpdatePill />);
    await expect
      .element(screen.getByRole("button", { name: "P3 Code is up to date. Check again" }))
      .toBeInTheDocument();
  });
});

describe("SidebarUpdatePill check for updates", () => {
  const upToDate: DesktopUpdateState = { ...baseState, status: "up-to-date" };
  const checkAgain = "P3 Code is up to date. Check again";

  it("also refreshes the P3 Cloud setup when signed in", async () => {
    setup(upToDate, { orgPhase: "ready" });
    await using screen = await render(<SidebarUpdatePill />);
    using bridge = withDesktopBridge(upToDate);
    using toast = vi.spyOn(toastManager, "add");

    await screen.getByRole("button", { name: checkAgain }).click();

    await vi.waitFor(() => expect(bridge.checkForUpdate).toHaveBeenCalledTimes(1));
    expect(org.refresh).toHaveBeenCalledWith({ environmentId: "primary", input: {} });
    expect(toast).not.toHaveBeenCalled();
  });

  it("says when the P3 Cloud refresh fails, without holding up the update check", async () => {
    setup(upToDate, { orgPhase: "ready" });
    await using screen = await render(<SidebarUpdatePill />);
    using bridge = withDesktopBridge(upToDate);
    using toast = vi.spyOn(toastManager, "add");
    // A sync that fails still answers: its reason is the status's error.
    org.refresh.mockResolvedValueOnce(
      AsyncResult.success(orgStatus({ phase: "ready", error: "Could not finish setting up." })),
    );

    await screen.getByRole("button", { name: checkAgain }).click();

    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Could not refresh your P3 Cloud setup",
          description: "Could not finish setting up.",
        }),
      ),
    );
    expect(bridge.checkForUpdate).toHaveBeenCalledTimes(1);
  });

  it("only checks for an app update when not signed in to a P3 Cloud", async () => {
    setup(upToDate, { orgPhase: "signed-out" });
    await using screen = await render(<SidebarUpdatePill />);
    using bridge = withDesktopBridge(upToDate);

    await screen.getByRole("button", { name: checkAgain }).click();

    await vi.waitFor(() => expect(bridge.checkForUpdate).toHaveBeenCalledTimes(1));
    expect(org.refresh).not.toHaveBeenCalled();
  });
});
