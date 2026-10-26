import { createFileRoute } from "@tanstack/react-router";

import { ExowattCustomizeCategoryPlaceholder } from "../components/exowatt-customize/ExowattCustomizeCategoryPlaceholder";

export const Route = createFileRoute("/settings/customize/extensions")({
  component: () => <ExowattCustomizeCategoryPlaceholder category="Extensions" />,
});
