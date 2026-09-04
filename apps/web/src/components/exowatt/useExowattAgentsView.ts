import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { Schema } from "effect";
import { useCallback, useMemo } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";

/** Which surface `/agents` shows: the Command Center or the flat fleet list. */
export type ExowattAgentsView = "command" | "fleet";

const VIEW_KEY = "t3code:exowatt-agents-view";
const FOCUS_KEY = "t3code:exowatt-command-center-focus";

const ViewSchema = Schema.Literals(["command", "fleet"]);
const FocusSchema = Schema.NullOr(
  Schema.Struct({ environmentId: Schema.String, threadId: Schema.String }),
);

/** What `/agents` opens to when nothing has been chosen on this device. */
export const EXOWATT_DEFAULT_AGENTS_VIEW: ExowattAgentsView = "command";

/**
 * Device-local viewing preference. The Command Center is the Agents page;
 * the flat fleet list stays one click away behind the toggle, and a device
 * that picked it keeps it.
 */
export function useExowattAgentsView(): [ExowattAgentsView, (view: ExowattAgentsView) => void] {
  const [view, setView] = useLocalStorage<ExowattAgentsView, string>(
    VIEW_KEY,
    EXOWATT_DEFAULT_AGENTS_VIEW,
    ViewSchema,
  );
  return [view, setView];
}

/** The thread whose chat sits in the Command Center's center pane. Device local. */
export function useExowattCommandCenterFocus(): [
  ScopedThreadRef | null,
  (ref: ScopedThreadRef | null) => void,
] {
  const [stored, setStored] = useLocalStorage(FOCUS_KEY, null, FocusSchema);
  const focus = useMemo<ScopedThreadRef | null>(
    () =>
      stored
        ? {
            environmentId: EnvironmentId.make(stored.environmentId),
            threadId: ThreadId.make(stored.threadId),
          }
        : null,
    [stored],
  );
  const setFocus = useCallback(
    (ref: ScopedThreadRef | null) =>
      setStored(ref ? { environmentId: ref.environmentId, threadId: ref.threadId } : null),
    [setStored],
  );
  return [focus, setFocus];
}
