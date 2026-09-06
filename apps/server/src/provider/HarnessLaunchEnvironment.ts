import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";

// These values alter how a harness process starts rather than configuring it, so
// they are stripped from EVERY base environment — the login-shell capture and the
// process.env fallbacks alike. The fallback matters: the desktop deliberately runs
// this server with ELECTRON_RUN_AS_NODE=1, so an unfiltered fallback would forward
// exactly the variable this list exists to block.
//
// - ELECTRON_RUN_AS_NODE: makes an Electron-backed harness run as plain Node.
// - NODE_OPTIONS / BUN_OPTIONS: inject runtime flags or a --preload into the child.
//   phi is a Bun executable, so BUN_OPTIONS=--preload=x.js fully hijacks it
//   (verified against the installed binary).
// - NODE_CHANNEL_FD: attaches an inherited IPC channel the child did not ask for.
// - ORIGINAL_XDG_CURRENT_DESKTOP: Electron launcher implementation detail.
// - PWD / OLDPWD: describe the login shell's directory, not the spawn cwd; tools
//   that read $PWD instead of getcwd() would otherwise see the wrong project.
// Deliberately NOT a NODE_*/BUN_* wildcard: certificate paths and similar are
// legitimate user configuration.
export const HARNESS_ENVIRONMENT_DENYLIST = new Set([
  "ELECTRON_RUN_AS_NODE",
  "NODE_OPTIONS",
  "BUN_OPTIONS",
  "NODE_CHANNEL_FD",
  "ORIGINAL_XDG_CURRENT_DESKTOP",
  "PWD",
  "OLDPWD",
]);

/** Strip the denylist from any candidate base environment. Names only; values untouched. */
export const sanitizeHarnessEnvironment = (
  environment: Readonly<NodeJS.ProcessEnv>,
): NodeJS.ProcessEnv =>
  Object.fromEntries(
    Object.entries(environment).filter(([name]) => !HARNESS_ENVIRONMENT_DENYLIST.has(name)),
  );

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
  const baseEnvironment = sanitizeHarnessEnvironment(
    loginShellEnvironment === undefined ? fallbackEnvironment : loginShellEnvironment,
  );

  return HarnessLaunchEnvironment.of({
    forChild: (overlay = {}) => ({ ...baseEnvironment, ...overlay }),
  });
}

// REQUIRES the service on purpose. An earlier optional lookup (Effect.serviceOption
// with a process.env fallback) shipped with the layer wired where only the reactor
// could see it; every harness spawn silently fell back to the stripped desktop env
// and the login-shell pass-through did nothing in production. Requiring the service
// turns a wiring mistake into a type error at the consumer.
export const forChild = (overlay: Readonly<NodeJS.ProcessEnv> = {}) =>
  Effect.gen(function* () {
    const service = yield* HarnessLaunchEnvironment;
    return service.forChild(overlay);
  });

export const layer = Layer.effect(
  HarnessLaunchEnvironment,
  Effect.map(ServerConfig.ServerConfig, (config) => make(config.harnessEnvironment)),
);

export const layerTest = (
  loginShellEnvironment: Readonly<Record<string, string>> | undefined,
  fallbackEnvironment: NodeJS.ProcessEnv = process.env,
) => Layer.succeed(HarnessLaunchEnvironment, make(loginShellEnvironment, fallbackEnvironment));
