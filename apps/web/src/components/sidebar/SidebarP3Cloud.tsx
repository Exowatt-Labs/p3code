import { useNavigate } from "@tanstack/react-router";
import { ClockIcon, UserRoundIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { useOrgSignIn } from "../OrgSignIn";
import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { type P3CloudProfile, resolveP3CloudProfile } from "./p3Cloud.logic";

const CONNECT_LABEL = "Click to connect to a P3 Cloud";

/** exowatt: the footer's P3 Cloud row; the sign-in itself stays in Settings › Sharing & access. */
export function SidebarP3Cloud() {
  const view = useOrgSignIn();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const profile = resolveP3CloudProfile(view?.status ?? null);
  if (view === null || profile === null) return null;

  const openSettings = () => {
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/settings/access" });
  };
  const handleClick = async () => {
    if (profile.kind === "signed-out" && !profile.connecting) {
      const failure = await view.signIn();
      if (failure !== null) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not connect to P3 Cloud",
            description: failure,
          }),
        );
      }
    }
    // Settings shows the code and link to open, the approval state, Try again and Sign out.
    openSettings();
  };

  const label =
    profile.kind === "signed-in"
      ? profile.name
      : profile.connecting
        ? "Finish signing in in your browser"
        : CONNECT_LABEL;
  const detail =
    profile.kind === "signed-in"
      ? profile.pending
        ? `${profile.email} · waiting for ${view.organization} to approve your access`
        : `${profile.email} · signed in to P3 Cloud`
      : profile.connecting
        ? "Signing in to P3 Cloud"
        : `Sign in with ${view.organization}`;

  return (
    <SidebarMenuItem className="min-w-0 flex-1">
      <Tooltip>
        <TooltipTrigger
          render={
            <SidebarMenuButton
              aria-label={`P3 Cloud: ${label}. ${detail}`}
              disabled={view.busy}
              onClick={() => void handleClick()}
            />
          }
        >
          <P3CloudAvatar profile={profile} busy={view.busy} />
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {profile.kind === "signed-in" && profile.pending ? (
            <span className="text-warning">
              <ClockIcon aria-hidden className="size-3.5" />
            </span>
          ) : null}
        </TooltipTrigger>
        <TooltipPopup side="top">{detail}</TooltipPopup>
      </Tooltip>
    </SidebarMenuItem>
  );
}

function P3CloudAvatar({
  profile,
  busy,
}: {
  readonly profile: P3CloudProfile;
  readonly busy: boolean;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const circle = "flex size-5 shrink-0 items-center justify-center rounded-full bg-muted";
  if (profile.kind === "signed-out") {
    return (
      <span aria-hidden className={cn(circle, "text-muted-foreground")}>
        {busy ? <Spinner size="xs" tone="muted" /> : <UserRoundIcon className="size-3" />}
      </span>
    );
  }
  if (profile.avatarUrl !== null && failedUrl !== profile.avatarUrl) {
    return (
      <img
        aria-hidden
        alt=""
        src={profile.avatarUrl}
        referrerPolicy="no-referrer"
        className="size-5 shrink-0 rounded-full bg-muted object-cover"
        onError={() => setFailedUrl(profile.avatarUrl)}
      />
    );
  }
  return (
    <span aria-hidden className={cn(circle, "text-3xs font-semibold text-foreground")}>
      {profile.initials}
    </span>
  );
}
