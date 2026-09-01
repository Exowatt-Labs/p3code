import type { RuntimeSubagentStatus } from "@t3tools/client-runtime/state/subagentRuntime";

export interface AgentStatusPresentation {
  readonly dotClass: string;
  readonly label: string;
}

export const AGENT_STATUS_PRESENTATION: Record<RuntimeSubagentStatus, AgentStatusPresentation> = {
  pending: { dotClass: "bg-info", label: "Pending" },
  running: { dotClass: "bg-info", label: "Running" },
  waiting: { dotClass: "bg-warning", label: "Waiting · needs input" },
  idle: { dotClass: "bg-muted-foreground/50", label: "Idle · resumable" },
  completed: { dotClass: "bg-success", label: "Completed" },
  failed: { dotClass: "bg-destructive", label: "Failed" },
  cancelled: { dotClass: "bg-muted-foreground/60", label: "Cancelled" },
  interrupted: { dotClass: "bg-muted-foreground/60", label: "Interrupted" },
};

export function agentStatusAriaLabel(status: RuntimeSubagentStatus): string {
  return `Status: ${AGENT_STATUS_PRESENTATION[status].label}`;
}
