import { createFileRoute } from "@tanstack/react-router";

import { ExowattCustomizeCategoryPlaceholder } from "../components/exowatt-customize/ExowattCustomizeCategoryPlaceholder";

export const Route = createFileRoute("/customize/extensions")({
  component: () => <ExowattCustomizeCategoryPlaceholder category="Extensions" />,
});
