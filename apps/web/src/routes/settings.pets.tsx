import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/settings/pets")({
  beforeLoad: () => {
    throw redirect({ to: "/customize/pets", replace: true });
  },
});
