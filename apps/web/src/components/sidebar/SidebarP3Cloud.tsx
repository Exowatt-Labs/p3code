import { useNavigate } from "@tanstack/react-router";
import { ClockIcon, UserRoundIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import {
  LOCAL_NETWORK_HINT,
  localNetworkAdvice,
  openInBrowser,
  slowStartMessage,
  useOrgSignIn,
  useSlowStart,
} from "../OrgSignIn";
import { Button } from "../ui/button";
import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { type P3CloudProfile, resolveP3CloudProfile } from "./p3Cloud.logic";

const CONNECT_LABEL = "Click to connect to a P3 Cloud";
const WAITING_LABEL = "Finish in your browser";

type OrgSignInView = NonNullable<ReturnType<typeof useOrgSignIn>>;

/**
 * exowatt: the footer's P3 Cloud row. Signed out, it starts sign-in and shows its progress in
 * place (Cancel while the browser is open); signed in, it opens Settings › Sharing & access.
 */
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
  const signIn = async () => {
    const failure = await view.signIn();
    if (failure === null) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: failure.unreachable
          ? `P3 couldn't reach ${view.organization}'s sign-in server`
          : "Could not connect to P3 Cloud",
        description: failure.unreachable
          ? LOCAL_NETWORK_HINT
            ? `${localNetworkAdvice} Then try again.`
            : "Check your connection, then try again."
          : failure.text,
      }),
    );
  };
  const handleClick = () => {
    if (profile.kind === "signed-out") void signIn();
    else if (profile.kind === "waiting") {
      if (view.status.verifyUrl) openInBrowser(view.status.verifyUrl);
    } else openSettings();
  };

  return (
    <SidebarMenuItem className="min-w-0 flex-1">
      <div className="flex min-w-0 items-center gap-1">
        {view.starting ? (
          <StartingRow organization={view.organization} />
        ) : (
          <Tooltip>
            <TooltipTrigger
              render={
                <SidebarMenuButton
                  aria-label={`P3 Cloud: ${rowLabel(profile)}. ${rowDetail(profile, view)}`}
                  disabled={view.busy}
                  onClick={handleClick}
                />
              }
            >
              <P3CloudAvatar profile={profile} busy={view.busy} />
              <span className="min-w-0 flex-1 truncate">{rowLabel(profile)}</span>
              {profile.kind === "signed-in" && profile.pending ? (
                <span className="text-warning">
                  <ClockIcon aria-hidden className="size-3.5" />
                </span>
              ) : null}
            </TooltipTrigger>
            <TooltipPopup side="top">{rowDetail(profile, view)}</TooltipPopup>
          </Tooltip>
        )}
        {profile.kind === "waiting" ? (
          <Button
            size="xs"
            variant="ghost-muted"
            className="shrink-0"
            disabled={view.busy}
            onClick={() => void view.cancel()}
          >
            Cancel
          </Button>
        ) : null}
      </div>
    </SidebarMenuItem>
  );
}

function rowLabel(profile: P3CloudProfile): string {
  switch (profile.kind) {
    case "signed-out":
      return CONNECT_LABEL;
    case "waiting":
      return WAITING_LABEL;
    case "setting-up":
      return profile.progress ?? "Setting up this computer…";
    case "signed-in":
      return profile.name;
  }
}

function rowDetail(profile: P3CloudProfile, view: OrgSignInView): string {
  switch (profile.kind) {
    case "signed-out":
      return view.error ?? `Sign in with ${view.organization}`;
    case "waiting":
      return profile.code === null
        ? `Sign in with ${view.organization} in your browser. P3 Code continues on its own.`
        : `Approve code ${profile.code} in your browser.`;
    case "setting-up":
      return `Signed in to ${view.organization}. Setting up Phi with your models and tools.`;
    case "signed-in":
      return profile.pending
        ? `${profile.email} · waiting for ${view.organization} to approve your access`
        : `${profile.email} · signed in to P3 Cloud`;
  }
}

/** While the start request runs; after a few seconds it says P3 is still trying. */
function StartingRow({ organization }: { readonly organization: string }) {
  const slow = useSlowStart();
  const label = slow ? "Still trying to reach P3 Cloud…" : "Connecting to P3 Cloud…";
  return (
    <Tooltip>
      <TooltipTrigger
        render={<SidebarMenuButton aria-label={`P3 Cloud: ${label}`} aria-disabled />}
      >
        <P3CloudAvatar profile={{ kind: "signed-out" }} busy />
        <span className="min-w-0 flex-1 truncate">{label}</span>
      </TooltipTrigger>
      <TooltipPopup side="top">
        {slow ? slowStartMessage(organization) : `Signing in with ${organization}`}
      </TooltipPopup>
    </Tooltip>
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
  if (profile.kind !== "signed-in") {
    const working = busy || profile.kind !== "signed-out";
    return (
      <span aria-hidden className={cn(circle, "text-muted-foreground")}>
        {working ? <Spinner size="xs" tone="muted" /> : <UserRoundIcon className="size-3" />}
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
