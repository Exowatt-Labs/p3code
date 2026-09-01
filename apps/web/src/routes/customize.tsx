import { createFileRoute } from "@tanstack/react-router";

import { ExowattCustomizePage } from "../components/exowatt-customize/ExowattCustomizePage";

export const Route = createFileRoute("/customize")({
  component: ExowattCustomizePage,
});
