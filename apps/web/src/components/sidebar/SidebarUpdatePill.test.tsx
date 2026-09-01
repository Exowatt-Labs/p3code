import type { DesktopUpdateState } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolveSidebarUpdateControlState } from "./SidebarUpdatePill";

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
      tooltip: "Update 1.1.0 available. Click to install and restart.",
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

  it("uses not-allowed only when updater prerequisites are unavailable", () => {
    expect(resolve({ ...baseState, enabled: false, status: "disabled" })).toMatchObject({
      cursorClass: "cursor-not-allowed",
      disabled: true,
    });
  });
});
