# Providers and usage

Settings › Providers (agent harness instances, auth, models) and the Usage modal (cost, tokens, limits, price overrides).

## What exists

- provider-list: master/detail list of instances, each "Select <name>" with "Enable <name>" switch; "Add provider" (+ icon and list row); header "Update all" (`ProviderUpdatesAction`, only when updates exist) and "Refresh provider status" (`ProviderSettingsPanel.tsx`).
- instance-card: Driver, Status, "Display name", accent color ("Add/Change accent color for <name>", "Custom hex accent color"), Setup, Runtime, Environment "Variables", "Delete instance <id>" (`ProviderInstanceCard.tsx`).
- add-wizard: dialog "Add provider" → steps "Provider" (grid + "More providers" / "Or choose from ACP Registry"), "Identity" ("Label", "Instance ID", "Accent color"), "Config" (ACP: "Sign in"); footer Cancel/Back, Next, "Add instance" (ACP: "Continue to sign-in"); success toast "Provider instance added" (`AddProviderInstanceDialog.tsx`).
- codex-accounts: Codex step 0 offers "Configure manually" or "Continue with ChatGPT" → "Add ChatGPT account" ("Account name").
- auth: "Account" row, "Sign-in method" select, "Copy sign-in link", "Cancel sign-in" (`ProviderAuthenticationSection.tsx`).
- models: "Filter models", "Enable all"/"Disable all", per model "Show <name> in the model picker", favorites, "Move <name> up/down"; "Add custom model" (input + Add/Cancel), "Edit <slug>" opens `CustomModelEditor` (choices/options), "Remove <slug>".
- more sections: "Usage providers" ("Add hub", "No hubs configured."), text generators, "Advanced".
- usage-page: modal "Usage"; breadcrumb environment filter (menu item "Model prices") and provider filter; metric "Cost"/"Tokens"/"Limits"; period "Past 24h"/"7 days"/"30 days"/"90 days"; "Refresh usage"/"Refresh limits"; Totals, Breakdown (by model / by time), per-provider charts (`UsagePage.tsx`).
- limits: per-account remaining % and pace; reset credits behind "Use a reset credit?" → "Use credit" (`UsageLimits*.tsx`).
- price-overrides: dialog "Custom model prices": "Add model price", "New model ID", "Map <model> to model", per-field prices, "Save changes"; a model row opens its dialog with "Set price".

## How a user reaches it

- `/settings/providers` (nav "Providers", Agents group); `?instanceId=<id>` preselects an instance.
- `/usage` via `mod+u` (`usage.open`) or palette "Open usage".
- On the usage page: `c`/`t`/`l` switch metric, `mod+shift+1..4` set Past 24h/7/30/90 days (ignored in inputs and popups).

## Drive it with the Browser panel

- Providers: `preview_snapshot`, click "Select Replay (dev)"; assert the detail pane (`[data-provider-detail]`) shows its card. Toggle "Enable Replay (dev)", reload, assert it persisted, toggle back.
- Wizard: "Add provider" → pick a driver → Next → type "Label"/"Instance ID" → Next → "Add instance"; assert the toast and new list row. Bad/duplicate id blocks Next with an inline error. Cancel path: "Cancel" closes without a row.
- Cleanup: "Delete instance <id>" → confirm (destructive); dismissing the confirm keeps the row.
- Custom model: "Add custom model", type slug, Enter; assert row; Escape cancels; remove with "Remove <slug>".
- Accent: open "Add accent color for <name>", set hex; assert the swatch/badge; revert.
- Usage: `preview_act` press `t`, then `Control+Shift+2`; assert "Tokens" pressed and the window label; reload and assert the metric/period persisted (localStorage `t3code:usage-page-preferences:v1`).
- Empty paths: no environment → "Connect an environment to see usage."; none selected → "Select an environment to see usage.".
- Prices: environment menu → "Model prices", add a row, "Save changes", assert "Saved"; delete the row afterwards.

## Gotchas

- Do agent turns with the `Replay (dev)` provider (dev servers register it); real providers spend money and need real auth.
- Providers needs a connected environment ("Connect an environment to set up its providers."); read-only sessions show "Limited permissions".
- Usage defaults to the "Limits" metric, which has no period control; switch to Cost/Tokens first.
- "Update all", sign-in, "Continue with ChatGPT" and "Use credit" act on real installs/accounts; never click them in tests.
- Instance edits write server settings; delete test instances, custom models, hubs and price overrides you added.
