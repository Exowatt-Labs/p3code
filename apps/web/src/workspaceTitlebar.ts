// Narrow screens keep the sidebar toggle in the titlebar. Wider ones move it into the collapsed
// rail, whose column already offsets the page, so only window controls still need clearing.
export const COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS =
  "max-md:[[data-sidebar-state]_&]:pl-[var(--workspace-titlebar-content-left)] md:[[data-sidebar-state=collapsed]_&]:pl-[max(var(--workspace-gutter-start),calc(var(--workspace-controls-left)-var(--sidebar-collapsed-width,0px)+var(--workspace-titlebar-control-gap)))]";
