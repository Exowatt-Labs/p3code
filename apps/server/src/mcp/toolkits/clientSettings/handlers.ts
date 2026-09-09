// Exowatt distro: handlers for the client-settings push toolkit.
//
// The push is one server setting (`exowattClientSettingsPush`) written through
// the ordinary settings patch, so it persists, streams to every connected
// client with the rest of the server config, and is redacted like everything
// else. `setAt` is the generation clients key their once-only apply on.
import {
  type ClientSettingsApplyInput,
  type ClientSettingsApplyResult,
  type ClientSettingsPushGetResult,
  ClientSettingsToolError,
  type ClientSettingsToolName,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { ClientSettingsToolkit } from "./tools.ts";

type Deps = McpInvocationContext.McpInvocationContext | ServerSettings.ServerSettingsService;

const toolError = (tool: ClientSettingsToolName, detail: string) =>
  new ClientSettingsToolError({ tool, detail });

/**
 * Only a human-minted bearer session may push preferences onto every client;
 * an in-app agent session (which runs inside one of those clients) may not.
 */
const requireEnvironmentSession = (tool: ClientSettingsToolName) =>
  Effect.gen(function* () {
    const invocation = yield* McpInvocationContext.McpInvocationContext;
    if (invocation.principal !== "environment-session") {
      return yield* toolError(
        tool,
        "only an environment bearer session (t3 agent token) may change client settings",
      );
    }
    return invocation;
  });

const clientSettingsApply = Effect.fn("ClientSettingsToolkit.client_settings_apply")(function* (
  input: ClientSettingsApplyInput,
): Effect.fn.Return<ClientSettingsApplyResult, ClientSettingsToolError, Deps> {
  yield* requireEnvironmentSession("client_settings_apply");
  const keys = Object.keys(input.patch);
  if (keys.length === 0) {
    return yield* toolError("client_settings_apply", "patch must name at least one setting");
  }
  const settings = yield* ServerSettings.ServerSettingsService;
  const setAt = DateTime.formatIso(yield* DateTime.now);
  yield* settings
    .updateSettings({ exowattClientSettingsPush: { patch: input.patch, setAt } })
    .pipe(Effect.mapError((cause) => toolError("client_settings_apply", cause.message)));
  return { setAt, keys };
});

const clientSettingsPushGet = Effect.fn("ClientSettingsToolkit.client_settings_push_get")(
  function* (
    _input: Record<string, never>,
  ): Effect.fn.Return<ClientSettingsPushGetResult, ClientSettingsToolError, Deps> {
    yield* requireEnvironmentSession("client_settings_push_get");
    const settings = yield* ServerSettings.ServerSettingsService;
    const current = yield* settings.getSettings.pipe(
      Effect.mapError((cause) => toolError("client_settings_push_get", cause.message)),
    );
    return current.exowattClientSettingsPush;
  },
);

export const clientSettingsHandlers = {
  client_settings_apply: clientSettingsApply,
  client_settings_push_get: clientSettingsPushGet,
} satisfies Parameters<typeof ClientSettingsToolkit.toLayer>[0];

export const ClientSettingsToolkitHandlersLive =
  ClientSettingsToolkit.toLayer(clientSettingsHandlers);
