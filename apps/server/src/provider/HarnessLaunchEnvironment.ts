import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerConfig from "../config.ts";

// These values alter Node/Electron process startup rather than configuring a
// harness. In particular, ELECTRON_RUN_AS_NODE would make an Electron-backed
// harness run as plain Node, NODE_OPTIONS injects runtime flags, NODE_CHANNEL_FD
// attaches an inherited IPC channel, and ORIGINAL_XDG_CURRENT_DESKTOP is an
// Electron launcher implementation detail. Never forward them from the login
// shell capture; explicit P3 launch overlays remain authoritative.
export const HARNESS_ENVIRONMENT_DENYLIST = new Set([
  "ELECTRON_RUN_AS_NODE",
  "NODE_OPTIONS",
  "NODE_CHANNEL_FD",
  "ORIGINAL_XDG_CURRENT_DESKTOP",
]);

export class HarnessLaunchEnvironment extends Context.Service<
  HarnessLaunchEnvironment,
  {
    readonly forChild: (overlay?: Readonly<NodeJS.ProcessEnv>) => NodeJS.ProcessEnv;
  }
>()("t3/provider/HarnessLaunchEnvironment") {}

export function make(
  loginShellEnvironment: Readonly<Record<string, string>> | undefined,
  fallbackEnvironment: NodeJS.ProcessEnv = process.env,
): HarnessLaunchEnvironment["Service"] {
  const baseEnvironment =
    loginShellEnvironment === undefined
      ? fallbackEnvironment
      : Object.fromEntries(
          Object.entries(loginShellEnvironment).filter(
            ([name]) => !HARNESS_ENVIRONMENT_DENYLIST.has(name),
          ),
        );

  return HarnessLaunchEnvironment.of({
    forChild: (overlay = {}) => ({ ...baseEnvironment, ...overlay }),
  });
}

export const forChild = (overlay: Readonly<NodeJS.ProcessEnv> = {}) =>
  Effect.serviceOption(HarnessLaunchEnvironment).pipe(
    Effect.map(
      Option.match({
        onNone: () => ({ ...process.env, ...overlay }),
        onSome: (service) => service.forChild(overlay),
      }),
    ),
  );

export const layer = Layer.effect(
  HarnessLaunchEnvironment,
  Effect.map(ServerConfig.ServerConfig, (config) => make(config.harnessEnvironment)),
);

export const layerTest = (
  loginShellEnvironment: Readonly<Record<string, string>> | undefined,
  fallbackEnvironment: NodeJS.ProcessEnv = process.env,
) => Layer.succeed(HarnessLaunchEnvironment, make(loginShellEnvironment, fallbackEnvironment));
