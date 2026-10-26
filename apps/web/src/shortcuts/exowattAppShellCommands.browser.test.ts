import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";

import { registerExowattAppShellCommands } from "./exowattAppShellCommands";

const keybindings = () =>
  compileResolvedKeybindingsConfig([{ key: "mod+,", command: "settings.open" }]);

function fakeRouter(pathname: string) {
  return { state: { location: { pathname } }, navigate: vi.fn(async () => undefined) };
}

function pressModComma(): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: ",",
    code: "Comma",
    ctrlKey: true,
    cancelable: true,
    bubbles: true,
  });
  window.dispatchEvent(event);
  return event;
}

// exowatt: P3's mod+, opens the Settings modal through the app-shell dispatcher.
describe("P3 app-shell commands", () => {
  it("opens Settings from the app and consumes the key", () => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const router = fakeRouter("/");
    using _commands = {
      [Symbol.dispose]: registerExowattAppShellCommands(router as never, { keybindings }),
    };

    const event = pressModComma();

    expect(event.defaultPrevented).toBe(true);
    expect(router.navigate).toHaveBeenCalledExactlyOnceWith({ to: "/settings" });
  });

  it("keeps the current Settings page when Settings is already open", () => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const router = fakeRouter("/settings/customize");
    using _commands = {
      [Symbol.dispose]: registerExowattAppShellCommands(router as never, { keybindings }),
    };

    const event = pressModComma();

    expect(event.defaultPrevented).toBe(true);
    expect(router.navigate).not.toHaveBeenCalled();
  });
});
