/**
 * "Open as thread" on a bead row in /agents › My board.
 *
 * The escalation ladder made clickable: an outside agent (or a person) files a
 * feads bead, and a human decides it deserves a coding thread. The menu only
 * picks the project — the brief is built on the server from the bead, so nothing
 * about the wording lives here — then the new thread is opened.
 *
 * @module ExowattOpenBeadThreadMenu
 */
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Cause from "effect/Cause";
import { useCallback, useMemo, useState } from "react";

import { useProjects } from "../../state/entities";
import { exowattFeadsEnvironment } from "../../state/exowattFeads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";

function describeFailure(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  if (typeof error === "object" && error !== null && "reason" in error) {
    const reason = (error as { readonly reason?: unknown }).reason;
    if (typeof reason === "string" && reason.length > 0) return reason;
  }
  return error instanceof Error && error.message.length > 0 ? error.message : "feads refused.";
}

/** The one sentence each refusal reason gets; anything else is shown verbatim. */
function failureDescription(reason: string): string {
  switch (reason) {
    case "no_default_model":
      return "That project has no default model. Pick one in its settings and try again.";
    case "project_not_found":
      return "That project is no longer on this server.";
    case "not_configured":
      return "No feads token is configured on this server.";
    default:
      return reason;
  }
}

export function ExowattOpenBeadThreadMenu({
  environmentId,
  issueId,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly issueId: string;
  /** What the bead is, for the aria label and the toasts. */
  readonly label: string;
}) {
  const projects = useProjects();
  const navigate = useNavigate();
  const openThread = useAtomCommand(exowattFeadsEnvironment.openThread, { reportFailure: false });
  const [opening, setOpening] = useState(false);
  // Only this server's projects: the bead is opened where the feads token is.
  const candidates = useMemo(
    () => projects.filter((project) => project.environmentId === environmentId),
    [environmentId, projects],
  );

  const open = useCallback(
    (projectId: ProjectId) => {
      if (opening) return;
      setOpening(true);
      void (async () => {
        const result = await openThread({ environmentId, input: { issueId, projectId } });
        setOpening(false);
        if (result._tag === "Failure") {
          toastManager.add({
            type: "error",
            title: `Could not open ${issueId} as a thread`,
            description: failureDescription(describeFailure(result.cause)),
          });
          return;
        }
        // The comment on the bead is best effort; the thread is not.
        if (!result.value.commentPosted) {
          toastManager.add({
            type: "info",
            title: `Opened ${issueId}`,
            description: `The thread is open, but the bead was not annotated: ${
              result.value.commentError ?? "feads refused."
            }`,
          });
        }
        await navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId: result.value.threadId },
        });
      })();
    },
    [environmentId, issueId, navigate, openThread, opening],
  );

  if (candidates.length === 0) return null;

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={opening}
            aria-label={`Open as thread: ${label}`}
          >
            Open as thread
          </Button>
        }
      />
      <MenuPopup align="end">
        {candidates.map((project) => (
          <MenuItem
            key={`${project.environmentId}:${project.id}`}
            onClick={() => open(project.id)}
            disabled={opening}
          >
            {project.title}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}
