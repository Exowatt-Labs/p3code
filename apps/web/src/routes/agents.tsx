import { createFileRoute } from "@tanstack/react-router";

import { ExowattAgentsFleetPage } from "../components/exowatt/ExowattAgentsFleetPage";

export const Route = createFileRoute("/agents")({
  component: ExowattAgentsFleetPage,
});
