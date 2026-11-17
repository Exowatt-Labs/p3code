import { DEFAULT_SERVER_SETTINGS, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { projectThemeId } from "./exowattProjectTheme.logic";

const project = ProjectId.make("project-1");
const settings = (defaultTheme?: string) => ({
  ...DEFAULT_SERVER_SETTINGS,
  defaultTheme: "ocean",
  projectSettingsOverrides: {
    [project]: {
      defaultRuntimeMode: "full-access" as const,
      ...(defaultTheme === undefined ? {} : { defaultTheme }),
    },
  },
});

describe("project theme", () => {
  it("names the project's own theme", () => {
    expect(projectThemeId(settings("exowatt-dune"), project)).toBe("exowatt-dune");
  });

  it("falls back to the client's theme without a project override", () => {
    // The environment theme was already adopted as the client's own, so it is not repeated here.
    expect(projectThemeId(settings(), project)).toBe(null);
    expect(projectThemeId(settings(""), project)).toBe(null);
    expect(projectThemeId(settings("ember"), ProjectId.make("project-2"))).toBe(null);
    expect(projectThemeId(settings("ember"), null)).toBe(null);
    expect(projectThemeId(null, project)).toBe(null);
  });
});
