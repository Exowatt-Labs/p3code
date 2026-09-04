// Exowatt distro: which threads run the relay profile.
//
// A relay thread (Luna, thinking off, `thread_*` tools only) passes the
// user's words to other threads and waits on them. Its chat shows the
// digest and work-log rows the server leaves on it; an ordinary thread's
// chat does not. The profile is the thread's own model option, so this is
// the one place the web app asks "is this a relay?".
import {
  EXOWATT_AGENT_PROFILE_OPTION_ID,
  EXOWATT_RELAY_AGENT_PROFILE,
  type ModelSelection,
} from "@t3tools/contracts";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";

export function isRelayThread(thread: {
  readonly modelSelection: ModelSelection | null | undefined;
}): boolean {
  return (
    getModelSelectionStringOptionValue(thread.modelSelection, EXOWATT_AGENT_PROFILE_OPTION_ID) ===
    EXOWATT_RELAY_AGENT_PROFILE
  );
}
