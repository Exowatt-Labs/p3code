// Exowatt distro: MCP tool contracts for pushing client-local settings.
//
// Appearance, fonts, sidebar layout and confirmation preferences live in each
// P3 client's own storage, not on the server, so an agent driving P3 over MCP
// cannot read or write them directly. `client_settings_apply` records a patch
// on the environment (ServerSettings.exowattClientSettingsPush) and every
// connected client applies it once; a client that connects later applies it
// on connect. See `useClientSettingsPushAdoption` in apps/web.
import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ClientSettingsPatch } from "./settings.ts";

export const ClientSettingsApplyInput = Schema.Struct({
  patch: ClientSettingsPatch.annotate({
    description:
      "Client-local settings to set on every P3 client: appearance (glassOpacity, appearanceContrast, exowatt.accent, fontSize*, fontFamily*, fontSmoothing), sidebar (exowatt.sidebarDensity, exowatt.sidebarSort, exowatt.sidebarSortReversed, exowatt.sidebarGroupByProject, exowatt.sidebarNestDispatched, sidebarThreadPreviewCount), session-state callouts (exowatt.workspaceStateCallouts), sidebar filters (exowatt.sidebarFilterWindow: all|24h|48h|7d, exowatt.sidebarFilterThisDevice, exowatt.sidebarFilterNeedsMe, exowatt.sidebarFilterHideSettled), confirmations (confirmQuit, confirmThreadArchive, confirmThreadDelete), browser defaults, timestampFormat, wordWrap, favorites, providerModelPreferences. Pass only the keys to change; at least one is required.",
  }),
});
export type ClientSettingsApplyInput = typeof ClientSettingsApplyInput.Type;

export const ClientSettingsApplyResult = Schema.Struct({
  /** The push generation; clients apply each generation exactly once. */
  setAt: IsoDateTime,
  /** The keys the push carries. */
  keys: Schema.Array(TrimmedNonEmptyString),
});
export type ClientSettingsApplyResult = typeof ClientSettingsApplyResult.Type;

export const ClientSettingsPushGetResult = Schema.Struct({
  /** The last push recorded on this environment, or an empty patch with setAt "" when none. */
  patch: ClientSettingsPatch,
  setAt: Schema.String,
});
export type ClientSettingsPushGetResult = typeof ClientSettingsPushGetResult.Type;

export const ClientSettingsToolName = Schema.Literals([
  "client_settings_apply",
  "client_settings_push_get",
]);
export type ClientSettingsToolName = typeof ClientSettingsToolName.Type;

export class ClientSettingsToolError extends Schema.TaggedError<ClientSettingsToolError>()(
  "ClientSettingsToolError",
  {
    tool: ClientSettingsToolName,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `${this.tool} failed: ${this.detail}`;
  }
}
