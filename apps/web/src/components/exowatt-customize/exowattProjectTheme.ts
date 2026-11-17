import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { useComposerDraftStore } from "../../composerDraftStore";
import { setProjectTheme } from "../../hooks/useTheme";
import type { AppRouter } from "../../router";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { resolveThreadRouteTarget, type ThreadRouteTarget } from "../../threadRoutes";
import { projectThemeId } from "./exowattProjectTheme.logic";

type OpenProject = { readonly environmentId: EnvironmentId; readonly projectId: ProjectId };

function openProjectThemeAtom(target: ThreadRouteTarget | null, draft: OpenProject | null) {
  if (target?.kind !== "server" && draft === null) return null;
  return Atom.make((get) => {
    const project =
      target?.kind === "server"
        ? get(environmentThreadShells.quietThreadShellAtom(target.threadRef))
        : draft;
    return project === null
      ? null
      : projectThemeId(
          get(serverEnvironment.configValueAtom(project.environmentId))?.settings,
          project.projectId,
        );
  });
}

/**
 * exowatt: shows the open thread's (or draft's) project theme, and the client's own theme on
 * screens without one. Applied on route resolve, so switching threads swaps colors in place.
 */
export function startProjectThemeSync(router: AppRouter): void {
  let openKey: string | null = null;
  let unsubscribe = () => {};
  const update = () => {
    const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
    const draft =
      target?.kind === "draft"
        ? useComposerDraftStore.getState().getDraftSession(target.draftId)
        : null;
    // A draft can move to another project, so its project is part of the key.
    const key =
      target?.kind === "server"
        ? `${target.threadRef.environmentId}:${target.threadRef.threadId}`
        : draft
          ? `${draft.environmentId}:${draft.projectId}`
          : null;
    if (key === openKey) return;
    openKey = key;
    unsubscribe();
    const atom = openProjectThemeAtom(target, draft);
    if (atom === null) {
      unsubscribe = () => {};
      setProjectTheme(null);
      return;
    }
    unsubscribe = appAtomRegistry.subscribe(atom, setProjectTheme, { immediate: true });
  };
  router.subscribe("onResolved", update);
  // Fires on every keystroke; the key check keeps that cheap.
  useComposerDraftStore.subscribe(update);
  update();
}
