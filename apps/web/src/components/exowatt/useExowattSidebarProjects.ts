import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useMemo } from "react";

import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import type { Project } from "../../types";
import { useClientSettings } from "../../hooks/useSettings";
import {
  orderExowattSidebarSectionProjects,
  partitionExowattSidebarSections,
  type ExowattSidebarShelves,
} from "./exowattSidebarSections";
import { useExowattSidebarCollapsedProjects } from "./useExowattSidebarCollapsedProjects";

/** View-only project sections over v2's already filtered and sorted shelves. */
export function useExowattSidebarProjects(input: {
  readonly projects: readonly SidebarProjectSnapshot[];
  readonly orderedProjects: readonly Project[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly shelves: ExowattSidebarShelves<EnvironmentThreadShell>;
}) {
  const grouped = useClientSettings((s) => s["exowatt.sidebarGroupByProject"]);
  const projectSort = useClientSettings((s) => s["exowatt.sidebarProjectSort"]);
  const { collapsedProjectKeys, toggleProjectCollapsed } = useExowattSidebarCollapsedProjects();
  const sections = useMemo(() => {
    const manualRanks = new Map(
      input.orderedProjects.map(
        (project, index) => [`${project.environmentId}:${project.id}`, index] as const,
      ),
    );
    return partitionExowattSidebarSections(input.shelves, {
      groupByProject: grouped,
      projects: grouped
        ? orderExowattSidebarSectionProjects(
            input.projects,
            input.threads,
            projectSort,
            manualRanks,
          )
        : input.projects,
      collapsedProjectKeys,
    });
  }, [
    collapsedProjectKeys,
    grouped,
    input.orderedProjects,
    input.projects,
    input.shelves,
    input.threads,
    projectSort,
  ]);
  return { grouped, sections, toggleProjectCollapsed };
}
