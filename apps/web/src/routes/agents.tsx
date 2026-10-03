import { createFileRoute } from "@tanstack/react-router";

import { ExowattAgentsPage } from "../components/exowatt/ExowattAgentsPage";

export const Route = createFileRoute("/agents")({
  component: ExowattAgentsPage,
});
