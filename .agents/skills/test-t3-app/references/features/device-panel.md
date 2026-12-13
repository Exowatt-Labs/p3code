# Device panel

Right-panel surface that streams iOS simulators and Android emulators from a device host (`components/device/DevicePanel.tsx`, `DeviceWorkspace.tsx`), plus its settings at `/settings/devices`.

## What exists

- setup-wizard: "Set up devices" dialog, steps "Device hub" / "Simulators" / "Agent access"; switches "Enable device hub", "Allow agents to control devices"; "Check again" for simulator support; "Cancel", "Done".
- device-list: "iOS Simulators" / "Android Emulators" groups, rows "<host> · <version> · Running|Stopped", buttons "Open <name>" / "Start <name>".
- loading/empty/error: "Finding devices…", "Starting device…", "Opening device…", steps "Step 1 of 2: open device" / "Step 2 of 2: connect video"; "No simulators or emulators were found on this environment."; "The device hub failed to start."; "Retry".
- host warnings: "Retry device discovery on <host>", "Details for <host>", "Dismiss device warning for <host>", "Dismiss device error"; host status "Installing device tools…", "Device support could not start." + "Retry".
- stream: `role="application"` "iOS Simulator screen" / "Android Emulator screen", "Connecting video…", "Stream failed."; 3D phone frame.
- controls rail ("Device controls"): "Home", Android "Back" / "Recents", "Rotate device", "Device text size", "Device tools", "Save screenshot", "3D view" / "Flat view", "Attach Magic Keyboard", "More device actions" → "Float device over chat", "Close device panel", "Power off device" (or "Return device to the pool" for Simlock).
- tools panel: Appearance, Text size, Liquid Glass, Color filter, Orientation, accessibility toggles, Launch by bundle ID/package, Push notification, Host diagnostics, "Close tools".
- fold/duo: "Android fold controls" ("Fold device", "Unfold device"); "iPhone Duo stands" ("Fold shape", "Device stance": "Laptop stand", "Tent stand").
- device tab: tooltip "<host> · <version>"; rename by double-click or tab menu "Rename" → "Device tab name" input.
- settings: section "Devices" (switches "Device hub", "Agent device access", "Check versions" / "Update") and "Device sources" ("Local simulators" row, "Add source" → "Machine over SSH", "EAS Simulator", "Simlock pool (alpha)"; row "Test connection", "More" → "Remove").
- host editor: "Add device host" / "Edit device host" with Name, SSH target, "SSH options" (Identity file, Port), connection checks, "Save host" / "Cancel".

## How a user reaches it

- "Add panel surface" or "Open a surface" launcher → Device (`M`); needs an open thread.
- Settings sidebar → Devices (`/settings/devices`).

## Drive it with the Browser panel

- Without a device host you can still test: the setup wizard (open Device, assert "Set up devices", step through, "Cancel"), the empty/failed list states, and the whole settings page.
- Settings: open "Add source" → "Machine over SSH"; assert "Add device host", "Save host" stays disabled with an empty Name; "Cancel" closes with no new row. Reload to confirm nothing was saved.
- With a host: click "Open <name>", wait for "Connecting video…" to disappear, then use rail buttons and verify with `preview_snapshot` `includeImage: true` (video is not in the aria tree).
- Rename: double-click the device tab, type, Enter; Escape restores the old title; reload to confirm.
- Rail tooltips are hover-only; target buttons by aria-label from the snapshot.

## Gotchas

- `enableDeviceSupport` defaults off, so Device first shows the setup wizard; enabling "Device hub" installs and starts device tools on the server machine.
- Real streams need a device host: Xcode simulators on macOS, Android emulators, an SSH host, EAS or Simlock. A Linux dev box usually only reaches the empty or failed states.
- Fold controls show only for foldable Android devices; Duo stands only for a hinged iPhone Duo in 3D view; Back/Recents only on Android.
- Native app testing (`device_list`, `device_open`, `device_screenshot`) belongs to the `test-t3-mobile` skill, not here.
- Clean up: turn Device hub and Agent device access back off, remove hosts you added, and power off or return devices you started.
