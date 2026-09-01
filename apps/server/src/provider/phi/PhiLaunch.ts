import { tokenizeCliArgs } from "@t3tools/shared/cliArgs";

import { DEFAULT_PHI_BINARY } from "./PhiRpc.ts";

const RESERVED_PHI_LAUNCH_ARGUMENTS = new Set([
  "--continue",
  "-c",
  "--export",
  "--fork",
  "--help",
  "-h",
  "--list-models",
  "--mode",
  "--no-session",
  "--print",
  "-p",
  "--resume",
  "-r",
  "--session",
  "--session-dir",
  "--session-id",
  "--approve",
  "-a",
  "--no-approve",
  "-na",
  "--version",
  "-v",
]);

const PHI_ARGUMENTS_WITH_VALUES = new Set([
  "--api-key",
  "--append-system-prompt",
  "--exclude-tools",
  "-xt",
  "--extension",
  "-e",
  "--model",
  "--models",
  "--name",
  "-n",
  "--prompt-template",
  "--provider",
  "--skill",
  "--system-prompt",
  "--theme",
  "--thinking",
  "--tools",
  "-t",
  "--tui-mode",
  "--use-theme",
]);

const PHI_ARGUMENTS_WITHOUT_VALUES = new Set([
  "--no-builtin-tools",
  "-nbt",
  "--no-context-files",
  "-nc",
  "--no-extensions",
  "-ne",
  "--no-prompt-templates",
  "-np",
  "--no-skills",
  "-ns",
  "--no-themes",
  "--no-tools",
  "-nt",
  "--offline",
  "--verbose",
]);

export type PhiLaunchArgsResolution =
  | { readonly ok: true; readonly args: ReadonlyArray<string> }
  | { readonly ok: false; readonly message: string };

function reservedPhiArgument(arg: string): string | undefined {
  for (const reserved of RESERVED_PHI_LAUNCH_ARGUMENTS) {
    if (arg === reserved || (reserved.startsWith("--") && arg.startsWith(`${reserved}=`))) {
      return reserved;
    }
  }
  return undefined;
}

function normalizePhiBuiltInEqualsArguments(args: ReadonlyArray<string>): ReadonlyArray<string> {
  return args.flatMap((arg) => {
    const equalsIndex = arg.indexOf("=");
    if (equalsIndex <= 0) return [arg];
    const option = arg.slice(0, equalsIndex);
    return PHI_ARGUMENTS_WITH_VALUES.has(option) ? [option, arg.slice(equalsIndex + 1)] : [arg];
  });
}

/**
 * Phi may still receive native model, resource, extension, and trust flags.
 * P3 owns RPC mode, session location/identity, and approval enforcement.
 */
export function resolvePhiLaunchArgs(launchArgs: string): PhiLaunchArgsResolution {
  const args = normalizePhiBuiltInEqualsArguments(tokenizeCliArgs(launchArgs));
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    const reserved = reservedPhiArgument(arg);
    if (reserved !== undefined) {
      return {
        ok: false,
        message: `Phi launch argument '${reserved}' is controlled by P3 Code and cannot be overridden.`,
      };
    }
    if (arg === "--") {
      return { ok: false, message: "Phi launch arguments cannot include positional prompts." };
    }
    if (PHI_ARGUMENTS_WITH_VALUES.has(arg)) {
      if (args[index + 1] === undefined) {
        return { ok: false, message: `Phi launch argument '${arg}' requires a value.` };
      }
      index += 1;
      continue;
    }
    if (PHI_ARGUMENTS_WITHOUT_VALUES.has(arg) || (arg.startsWith("--") && arg.includes("="))) {
      continue;
    }
    if (arg.startsWith("--")) {
      if (
        args[index + 1] !== undefined &&
        !args[index + 1]!.startsWith("-") &&
        !args[index + 1]!.startsWith("@")
      ) {
        index += 1;
      }
      continue;
    }
    if (arg.startsWith("-")) {
      return { ok: false, message: `Phi launch argument '${arg}' is not supported by P3 Code.` };
    }
    return {
      ok: false,
      message: `Phi launch arguments cannot include positional prompt '${arg}'.`,
    };
  }
  return { ok: true, args };
}

export interface PhiRpcLaunch {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
}

/**
 * Builds the native Phi command without any `--no-*` customization flags.
 *
 * Keeping extension, package, context, skill, model, auth, and session
 * discovery enabled is what preserves the user's own `~/.pi/agent` state.
 */
export function buildPhiRpcLaunch(input: {
  readonly binaryPath?: string | undefined;
  readonly launchArgs: ReadonlyArray<string>;
  readonly environment: NodeJS.ProcessEnv;
  readonly ephemeral?: boolean | undefined;
  readonly runtimeExtensionPath?: string | undefined;
}): PhiRpcLaunch {
  return {
    command: input.binaryPath?.trim() || DEFAULT_PHI_BINARY,
    args: [
      "--mode",
      "rpc",
      ...(input.ephemeral === true ? ["--no-session"] : []),
      ...input.launchArgs,
      ...(input.runtimeExtensionPath ? ["--extension", input.runtimeExtensionPath] : []),
    ],
    env: { ...input.environment },
  };
}
