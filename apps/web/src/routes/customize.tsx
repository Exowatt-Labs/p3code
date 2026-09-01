import { Outlet, createFileRoute, redirect } from "@tanstack/react-router";

import { ExowattCustomizeLayout } from "../components/exowatt-customize/ExowattCustomizeLayout";

export const Route = createFileRoute("/customize")({
  beforeLoad: ({ location }) => {
    if (location.pathname === "/customize") {
      throw redirect({ to: "/customize/appearance", replace: true });
    }
  },
  component: () => (
    <ExowattCustomizeLayout>
      <Outlet />
    </ExowattCustomizeLayout>
  ),
});
