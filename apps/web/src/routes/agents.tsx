import { createFileRoute } from "@tanstack/react-router";

import { ExowattAgentsFleetPage } from "../components/exowatt/ExowattAgentsFleetPage";
import { ExowattCommandCenterPage } from "../components/exowatt/ExowattCommandCenterPage";
import { useExowattAgentsView } from "../components/exowatt/useExowattAgentsView";

function ExowattAgentsRoute() {
  const [view] = useExowattAgentsView();
  return view === "command" ? <ExowattCommandCenterPage /> : <ExowattAgentsFleetPage />;
}

export const Route = createFileRoute("/agents")({
  component: ExowattAgentsRoute,
});
