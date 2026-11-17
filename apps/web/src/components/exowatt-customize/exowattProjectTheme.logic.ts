import type { ProjectId, ServerSettings } from "@t3tools/contracts";

/** The theme a project names on its environment, or null to show the client's own theme. */
export function projectThemeId(
  settings: Pick<ServerSettings, "projectSettingsOverrides"> | null | undefined,
  projectId: ProjectId | null | undefined,
): string | null {
  if (!settings || !projectId) return null;
  return settings.projectSettingsOverrides[projectId]?.defaultTheme || null;
}
