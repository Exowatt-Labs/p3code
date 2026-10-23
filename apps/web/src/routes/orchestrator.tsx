import { createFileRoute } from "@tanstack/react-router";

import { ExowattOrchestratorPage } from "../components/exowatt/orchestrator/ExowattOrchestratorPage";

export const Route = createFileRoute("/orchestrator")({
  component: ExowattOrchestratorPage,
});
