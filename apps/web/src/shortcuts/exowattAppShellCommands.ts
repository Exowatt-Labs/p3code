import type { AnyRouter } from "@tanstack/react-router";

import { registerCommands, type CommandScopeOptions } from "./dispatcher";

const SETTINGS_PATH = /^\/settings(\/|$)/;

/**
 * exowatt: P3's app-shell shortcuts. `settings.open` (mod+,) opens the Settings modal from
 * anywhere in the shell; inside Settings it keeps the current page.
 */
export function registerExowattAppShellCommands(
  router: Pick<AnyRouter, "navigate" | "state">,
  options: CommandScopeOptions = {},
): () => void {
  return registerCommands(
    {
      "settings.open": (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat || SETTINGS_PATH.test(router.state.location.pathname)) return;
        void router.navigate({ to: "/settings" });
      },
    },
    options,
  );
}
