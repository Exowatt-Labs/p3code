/**
 * exowatt: the "Bots" sidebar section (on by default, `exowatt.fluxbotsSidebar`). Up to two pinned
 * FluxBots with a count of what each is waiting on; a row opens `/bots/$botId`. Every request
 * lives under the enabled branch, so a client that turns it off asks FluxBots nothing.
 */
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import type { EnvironmentId, ExowattFluxbotsBot } from "@t3tools/contracts";
import { BotIcon, PinIcon } from "lucide-react";

import { useExowattFluxbotsStatus } from "../../hooks/useExowattFluxbots";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { deriveProjectIdentity } from "../../projectIdentity";
import { exowattFluxbotsEnvironment } from "../../state/exowattFluxbots";
import { useEnvironmentQuery } from "../../state/query";
import { type CommandPaletteActionItem, ITEM_ICON_CLASS } from "../CommandPalette.logic";
import { ProjectMonogram } from "../ProjectMonogram";
import { SidebarHeaderIconButton } from "../sidebar/SidebarThreadHeader";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "../ui/menu";
import { SidebarGroup, SidebarMenuButton } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  exowattBotStatusTone,
  type ExowattBotStatusTone,
  exowattCanPinBot,
  exowattPinnedBotRows,
  exowattTogglePinnedBot,
} from "./exowattSidebarBotsLogic";

const STATUS_DOT: Record<ExowattBotStatusTone, string> = {
  busy: "bg-info",
  "needs-you": "bg-warning",
  error: "bg-destructive",
  paused: "bg-muted-foreground/40",
  idle: "bg-success",
};

export function ExowattBotStatusDot(props: {
  readonly status: string;
  readonly className?: string | undefined;
}) {
  const tone = exowattBotStatusTone(props.status);
  return (
    <span
      aria-label={props.status.replace(/_/g, " ")}
      className={cn("size-2 shrink-0 rounded-full", STATUS_DOT[tone], props.className)}
    />
  );
}

/** A bot's round avatar (its initials, in the colors project avatars use) with its status dot on the corner. */
export function ExowattBotAvatar(props: {
  readonly bot: Pick<ExowattFluxbotsBot, "name" | "status">;
  readonly className?: string | undefined;
}) {
  const identity = deriveProjectIdentity(props.bot.name);
  // A person-style initial ("O", "PT"), not the project monogram's first-and-last letter ("OE").
  const initials = (props.bot.name.match(/[\p{L}\p{N}]+/gu) ?? [identity.monogram])
    .slice(0, 2)
    .map((word) => Array.from(word)[0]!.toUpperCase())
    .join("");
  return (
    <span className={cn("relative inline-flex size-5 shrink-0", props.className)}>
      <ProjectMonogram
        text={initials}
        color={identity.color}
        className="size-full [&>svg]:rounded-full"
      />
      <ExowattBotStatusDot
        status={props.bot.status}
        className="absolute -right-px -bottom-px size-[7px] ring-2 ring-sidebar"
      />
    </span>
  );
}

export function ExowattSidebarBots() {
  const enabled = useClientSettings((settings) => settings["exowatt.fluxbotsSidebar"]);
  return enabled ? <ExowattSidebarBotsSection /> : null;
}

function ExowattSidebarBotsSection() {
  const { environmentId, status, error } = useExowattFluxbotsStatus();
  // A server without the integration, or no server yet: say nothing rather than a broken row.
  if (environmentId === null || error !== null || status === null) return null;
  return (
    <SidebarGroup data-testid="exowatt-sidebar-bots">
      {status.configured ? (
        <ExowattSidebarBotRows environmentId={environmentId} />
      ) : (
        <SidebarMenuButton size="sm" render={<Link to="/settings/access" hash="fluxbots" />}>
          <BotIcon />
          <span>Connect FluxBots</span>
        </SidebarMenuButton>
      )}
    </SidebarGroup>
  );
}

function ExowattSidebarBotRows(props: { readonly environmentId: EnvironmentId }) {
  const target = { environmentId: props.environmentId, input: {} };
  const bots = useEnvironmentQuery(exowattFluxbotsEnvironment.bots(target));
  const attention = useEnvironmentQuery(exowattFluxbotsEnvironment.attention(target));
  const pins = useClientSettings((settings) => settings["exowatt.fluxbotsPinnedBots"]);
  const pathname = useLocation({ select: (location) => location.pathname });

  const allBots = bots.data ?? [];
  const rows = exowattPinnedBotRows(pins, allBots, attention.data?.items ?? []);
  const visibleIds = new Set(allBots.map((bot) => bot.id));
  const togglePin = (botId: string) =>
    updateClientSettings({
      "exowatt.fluxbotsPinnedBots": exowattTogglePinnedBot(
        pins,
        botId,
        bots.data ? visibleIds : undefined,
      ),
    });
  const livePins = pins.filter((id) => visibleIds.has(id));

  return (
    <>
      <div className="flex h-7 items-center gap-1 ps-2 text-xs font-medium text-sidebar-muted-foreground">
        <span className="min-w-0 flex-1 truncate">Bots</span>
        <Menu>
          <MenuTrigger render={<SidebarHeaderIconButton label="Pin bots" />}>
            <PinIcon className="size-3.5" />
          </MenuTrigger>
          <MenuPopup align="end" side="bottom" className="max-h-80 min-w-56">
            <MenuGroup>
              <MenuGroupLabel>Pin up to two bots</MenuGroupLabel>
              {bots.error ? (
                <MenuItem disabled>{bots.error}</MenuItem>
              ) : allBots.length === 0 ? (
                <MenuItem disabled>{bots.isPending ? "Loading…" : "No bots yet"}</MenuItem>
              ) : (
                allBots.map((bot) => (
                  <MenuCheckboxItem
                    key={bot.id}
                    checked={livePins.includes(bot.id)}
                    disabled={!exowattCanPinBot(livePins, bot.id)}
                    onCheckedChange={() => togglePin(bot.id)}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <ExowattBotStatusDot status={bot.status} />
                      <span className="truncate">{bot.name}</span>
                    </span>
                  </MenuCheckboxItem>
                ))
              )}
            </MenuGroup>
          </MenuPopup>
        </Menu>
      </div>
      {rows.length === 0 && !bots.isPending ? (
        <p className="px-2 pb-1 text-xs text-sidebar-muted-foreground/80">
          {bots.error ?? "Pin a bot to chat with it here."}
        </p>
      ) : null}
      {rows.map(({ bot, attentionCount }) => (
        <SidebarMenuButton
          key={bot.id}
          isActive={pathname === `/bots/${bot.id}`}
          // Thread rows' inset, gap and weight, so bots read as part of the same list.
          className="gap-2 px-2.5 font-normal"
          render={<Link to="/bots/$botId" params={{ botId: bot.id }} />}
        >
          <ExowattBotAvatar bot={bot} />
          <span className="min-w-0 flex-1 truncate">{bot.name}</span>
          {attentionCount > 0 ? (
            <Badge size="sm" variant="warning" aria-label={`${attentionCount} waiting on you`}>
              {attentionCount}
            </Badge>
          ) : null}
        </SidebarMenuButton>
      ))}
    </>
  );
}

/**
 * The pinned bots as avatars for the collapsed sidebar's rail, after a divider; each opens its
 * chat like the Bots section's rows. Nothing while the section is off or nothing is pinned.
 */
export function ExowattRailBots() {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const enabled = useClientSettings((settings) => settings["exowatt.fluxbotsSidebar"]) === true;
  const pins = useClientSettings((settings) => settings["exowatt.fluxbotsPinnedBots"]);
  const { environmentId, status } = useExowattFluxbotsStatus(enabled);
  const target =
    !enabled || environmentId === null || !status?.configured || pins.length === 0
      ? null
      : { environmentId, input: {} };
  const bots = useEnvironmentQuery(target && exowattFluxbotsEnvironment.bots(target));
  const attention = useEnvironmentQuery(target && exowattFluxbotsEnvironment.attention(target));
  if (target === null) return null;
  const rows = exowattPinnedBotRows(pins, bots.data ?? [], attention.data?.items ?? []);
  if (rows.length === 0) return null;
  return (
    <>
      <span aria-hidden className="h-px w-4 shrink-0 bg-foreground/10" />
      {rows.map(({ bot, attentionCount }) => {
        const current = pathname === `/bots/${bot.id}`;
        const label =
          attentionCount > 0 ? `${bot.name}, ${attentionCount} waiting on you` : bot.name;
        return (
          <Tooltip key={bot.id}>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="shrink-0"
                  aria-label={`Open ${label}`}
                  aria-current={current || undefined}
                  data-pressed={current || undefined}
                  onClick={() => void navigate({ to: "/bots/$botId", params: { botId: bot.id } })}
                />
              }
            >
              <ExowattBotAvatar bot={bot} />
            </TooltipTrigger>
            <TooltipPopup side="right">{label}</TooltipPopup>
          </Tooltip>
        );
      })}
    </>
  );
}

/** "Open bot: <name>" palette rows for the pinned bots; none while the section is off. */
export function useExowattBotPaletteItems(): CommandPaletteActionItem[] {
  const navigate = useNavigate();
  // Strictly `true`: with the section off, the palette reads no pins, environment or FluxBots data.
  const enabled = useClientSettings((settings) => settings["exowatt.fluxbotsSidebar"]) === true;
  const pins = useClientSettings((settings) => settings["exowatt.fluxbotsPinnedBots"]);
  const { environmentId, status } = useExowattFluxbotsStatus(enabled);
  const bots = useEnvironmentQuery(
    !enabled || environmentId === null || !status?.configured || pins.length === 0
      ? null
      : exowattFluxbotsEnvironment.bots({ environmentId, input: {} }),
  );
  if (!enabled) return [];
  return exowattPinnedBotRows(pins, bots.data ?? [], []).map(({ bot }) => ({
    kind: "action",
    value: `action:exowatt-bot:${bot.id}`,
    searchTerms: ["bot", "fluxbots", "chat", bot.name, bot.handle ?? ""].filter(Boolean),
    title: `Open bot: ${bot.name}`,
    icon: <BotIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      await navigate({ to: "/bots/$botId", params: { botId: bot.id } });
    },
  }));
}
