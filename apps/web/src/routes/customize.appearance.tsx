import { createFileRoute } from "@tanstack/react-router";

import { ExowattCustomizeAppearancePage } from "../components/exowatt-customize/ExowattCustomizePage";

export const Route = createFileRoute("/customize/appearance")({
  component: ExowattCustomizeAppearancePage,
});
