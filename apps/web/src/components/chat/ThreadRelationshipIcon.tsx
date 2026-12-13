import type { ProviderDriverKind, ServerProvider } from "@t3tools/contracts";
import { msg } from "gt-react";
import { BotIcon, type LucideIcon } from "lucide-react";
import { m, type MessageResolver } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import {
  hasInstanceBadge,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { THREAD_DETAILS_PANEL_STATUS_DOT_CLASS } from "./threadDetailsPanelStyles";

export function threadRelationshipStatusLabel(
  status: string | null,
  resolve: MessageResolver = m,
): string {
  switch (status) {
    case "preparing":
    case "starting":
      return resolve(msg({ context: "agent status" })`Starting`);
    case "running":
    case "in_progress":
      return resolve(msg({ context: "agent status" })`Running`);
    case "pending":
    case "queued":
      return resolve(msg({ context: "agent status" })`Queued`);
    case "waiting":
    case "blocked":
      return resolve(msg({ context: "agent status" })`Waiting`);
    case "completed":
      return resolve(msg({ context: "agent status" })`Done`);
    case "failed":
    case "error":
      return resolve(msg({ context: "agent status" })`Failed`);
    case "cancelled":
    case "interrupted":
      return resolve(msg({ context: "agent status" })`Stopped`);
    case "rolled_back":
      return resolve(msg({ context: "agent status" })`Reverted`);
    case "resolved_native":
      return resolve(msg({ context: "agent status" })`Resolved (native)`);
    case "resolved_portable":
      return resolve(msg({ context: "agent status" })`Resolved (portable)`);
    case "consumed":
      return resolve(msg({ context: "agent status" })`Consumed`);
    case "superseded":
      return resolve(msg({ context: "agent status" })`Superseded`);
    case "idle":
      return resolve(msg({ context: "agent status" })`Idle`);
    default:
      return resolve(msg({ context: "agent status" })`Unknown`);
  }
}

export function ThreadRelationshipIcon({
  driver,
  provider,
  providerEntries = [],
  anyInstanceBadge = hasInstanceBadge(providerEntries),
  status,
  fallbackIcon: FallbackIcon = BotIcon,
}: {
  driver?: ProviderDriverKind | undefined;
  provider?: ServerProvider | undefined;
  providerEntries?: ReadonlyArray<ProviderInstanceEntry>;
  /** For rows that can't take `providerEntries` but sit in the same list as rows that do. */
  anyInstanceBadge?: boolean;
  status: string | null;
  fallbackIcon?: LucideIcon;
}) {
  const iconClassName = "size-4 shrink-0 text-muted-foreground";
  const entry = driver
    ? providerEntries.find((candidate) => candidate.instanceId === provider?.instanceId)
    : undefined;
  const showInstanceBadge = entry !== undefined && shouldShowInstanceBadge(entry, providerEntries);
  // Only live or failed rows get a dot; done and idle rows say so in their label.
  const dotClassName =
    status === "running" || status === "in_progress" || status === "pending" || status === "waiting"
      ? "bg-info"
      : status === "failed" || status === "error"
        ? "bg-destructive"
        : null;
  return (
    <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
      {driver ? (
        <ProviderInstanceIcon
          driverKind={driver}
          displayName={entry?.displayName ?? provider?.displayName ?? driver}
          accentColor={entry?.accentColor}
          acpRegistryAgentId={entry?.acpRegistryAgentId}
          acpRegistryIconUrl={entry?.acpRegistryIconUrl ?? provider?.iconUrl}
          showBadge={showInstanceBadge}
          size="compact"
          iconClassName={iconClassName}
          className="z-auto"
        />
      ) : (
        <FallbackIcon className={iconClassName} />
      )}
      {dotClassName ? (
        <span
          className={cn(
            THREAD_DETAILS_PANEL_STATUS_DOT_CLASS,
            "absolute -right-0.5 ring-2 ring-card",
            anyInstanceBadge ? "-top-0.5" : "-bottom-0.5",
            dotClassName,
          )}
          aria-hidden="true"
        />
      ) : null}
    </span>
  );
}
