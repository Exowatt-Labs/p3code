// Exowatt distro: where the sidebar "Logs" button and its command-palette entry
// send the user. In the desktop app the main process reveals its log directory
// in the OS file manager; in browser mode (or if the reveal fails) we fall back
// to upstream's Diagnostics settings page, which has the trace/span log viewer
// and its own "Open logs folder" action.
import type { DesktopBridge } from "@t3tools/contracts";

export const EXOWATT_LOGS_DIAGNOSTICS_ROUTE = "/settings/diagnostics" as const;

export type ExowattOpenLogsOutcome = "revealed" | "diagnostics";

export interface ExowattOpenLogsInput {
  readonly bridge: Pick<DesktopBridge, "exowattOpenLogsDirectory"> | undefined;
  readonly openDiagnostics: () => void | Promise<void>;
}

export function resolveExowattLogsLabel(
  bridge: Pick<DesktopBridge, "exowattOpenLogsDirectory"> | undefined,
): string {
  return bridge?.exowattOpenLogsDirectory ? "Open logs folder" : "Open logs";
}

export async function openExowattLogs(
  input: ExowattOpenLogsInput,
): Promise<ExowattOpenLogsOutcome> {
  const reveal = input.bridge?.exowattOpenLogsDirectory;
  if (reveal) {
    const revealed = await reveal().catch(() => false);
    if (revealed) return "revealed";
  }
  await input.openDiagnostics();
  return "diagnostics";
}
