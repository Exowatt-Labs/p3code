import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { THEME_GUIDE } from "@t3tools/shared/themeCss";
import { MOBILE_THEME_IDS } from "@t3tools/shared/themePalettes";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Struct from "effect/Struct";
import * as EnvironmentTheme from "../../../environmentTheme.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { ThemeToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(ThemeToolkit, {
  t3_theme_read: McpToolAccess.reads(({ themeId }) =>
    Effect.gen(function* () {
      const themes = yield* EnvironmentTheme.EnvironmentThemeService;
      const {
        current,
        projects,
        themesDir,
        themes: published,
        theme,
      } = yield* themes.read(themeId).pipe(
        Effect.catchTags({
          EnvironmentThemeRefusedError: (error) =>
            Effect.fail(
              new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
            ),
          ServerSettingsError: () => Effect.fail(unavailable()),
        }),
      );
      return {
        current,
        projects,
        builtIn: MOBILE_THEME_IDS,
        published: published.map(({ id, name, css, background }) => ({
          id,
          name,
          hasCss: Boolean(css),
          hasBackground: background !== undefined,
        })),
        ...(theme === undefined ? {} : { theme: Struct.omit(theme, ["id", "background"]) }),
        themesDir,
        guide: THEME_GUIDE,
      };
    }),
  ),
  t3_theme_set: McpToolAccess.writesEnvironment(
    ({ themeId, theme, appearance, projectId }, check) =>
      Effect.gen(function* () {
        const input =
          projectId !== undefined
            ? themeId !== undefined && appearance === undefined && (themeId !== null || !theme)
              ? { projectId, themeId, theme }
              : undefined
            : themeId !== undefined && themeId !== null
              ? { themeId, theme, appearance }
              : themeId === undefined && theme === undefined && appearance !== undefined
                ? { appearance }
                : undefined;
        if (input === undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message:
              projectId === undefined
                ? "Give `themeId`, `appearance`, or both. `theme` needs a `themeId`."
                : "With `projectId`, give a `themeId` (null for the machine's theme) and no `appearance`.",
          });
        }
        if (projectId !== undefined) {
          const projects = yield* ProjectService.ProjectService;
          const project = yield* projects.getById(projectId).pipe(Effect.mapError(unavailable));
          if (Option.isNone(project)) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: `Project "${projectId}" does not exist on this machine.`,
            });
          }
        }
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
        const themes = yield* EnvironmentTheme.EnvironmentThemeService;
        const set = Effect.gen(function* () {
          // The turn may have ended, or the thread's modes changed, while this waited for the lock.
          yield* check;
          yield* themes.apply(input).pipe(
            Effect.catchTags({
              EnvironmentThemeRefusedError: (error) =>
                Effect.fail(
                  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
                ),
              EnvironmentThemeNotSelectedError: () => Effect.fail(unavailable()),
            }),
          );
          return {
            ...(themeId === undefined ? {} : { themeId }),
            ...(projectId === undefined ? {} : { projectId }),
            ...(appearance === undefined ? {} : { appearance }),
            published: theme !== undefined,
          };
        });
        return yield* scope.thread === undefined
          ? set
          : executor.withLock(scope.thread.threadId, set);
      }),
  ),
});
