<<<<<<< HEAD:apps/web/src/routes/_chat.settings.appearance.tsx
import { createFileRoute } from "@tanstack/react-router";

import { AppearanceSettingsPanel } from "../components/settings/AppearanceSettingsPanel";

function SettingsAppearanceRoute() {
  return <AppearanceSettingsPanel />;
}
||||||| b72740852f:apps/web/src/routes/settings.appearance.tsx
import { createFileRoute } from "@tanstack/react-router";

import { AppearanceSettingsPanel } from "../components/settings/SettingsPanels";

function SettingsAppearanceRoute() {
  return <AppearanceSettingsPanel />;
}
=======
import { createFileRoute, redirect } from "@tanstack/react-router";
>>>>>>> origin/exowatt/main:apps/web/src/routes/settings.appearance.tsx

<<<<<<< HEAD:apps/web/src/routes/_chat.settings.appearance.tsx
export const Route = createFileRoute("/_chat/settings/appearance")({
  component: SettingsAppearanceRoute,
||||||| b72740852f:apps/web/src/routes/settings.appearance.tsx
export const Route = createFileRoute("/settings/appearance")({
  component: SettingsAppearanceRoute,
=======
// exowatt: Appearance lives in Settings › Customize; keep old links and search anchors working.
export const Route = createFileRoute("/settings/appearance")({
  beforeLoad: ({ location }) => {
    throw redirect({ to: "/settings/customize", hash: location.hash, replace: true });
  },
>>>>>>> origin/exowatt/main:apps/web/src/routes/settings.appearance.tsx
});
