import { APP_GIT_SHA, APP_VERSION, IS_DEV_BUILD } from "../../branding";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { SidebarMenuItem } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export interface ExowattVersionLabelPresentation {
  readonly compactLabel: string;
  readonly t3VersionLabel: string;
  readonly p3VersionLabel: string;
  readonly copyText: string;
}

const normalizeVersion = (version: string): string => version.trim().replace(/^v/u, "");

const fullVersionLabel = (product: "t3code" | "P3 Code", version: string): string =>
  version === "dev" ? `${product} dev` : `${product} v${version}`;

export function formatExowattVersionLabel(
  appVersion: string,
  isDevelopment: boolean,
  gitSha = "",
): ExowattVersionLabelPresentation {
  const normalizedAppVersion = normalizeVersion(appVersion) || "dev";
  const upstreamVersion = /^(\d+\.\d+\.\d+)/u.exec(normalizedAppVersion)?.[1] ?? "dev";
  const p3Version = isDevelopment ? "dev" : normalizedAppVersion;
  const compactP3Version = p3Version.startsWith(`${upstreamVersion}-`)
    ? p3Version.slice(upstreamVersion.length + 1)
    : p3Version;
  // A dev build is whatever commit the checkout is on; make that visible so a
  // daily-driven dev app can be checked against exowatt/main at a glance.
  const shortSha = isDevelopment ? gitSha.trim().slice(0, 7) : "";
  const shaSuffix = shortSha ? `·${shortSha}` : "";
  const t3VersionLabel = fullVersionLabel("t3code", upstreamVersion);
  const p3VersionLabel = `${fullVersionLabel("P3 Code", p3Version)}${shortSha ? ` @ ${shortSha}` : ""}`;

  return {
    compactLabel: `T3 ${upstreamVersion} · P3 ${compactP3Version}${shaSuffix}`,
    t3VersionLabel,
    p3VersionLabel,
    copyText: `${t3VersionLabel}\n${p3VersionLabel}`,
  };
}

export function ExowattDevBuildPill() {
  return (
    <span
      className="inline-flex h-4 shrink-0 items-center rounded-full border border-primary/40 bg-primary/15 px-1.5 text-4xs font-semibold uppercase leading-none tracking-wider text-primary"
      data-exowatt-dev-pill
    >
      Dev
    </span>
  );
}

export function ExowattVersionLabel() {
  const presentation = formatExowattVersionLabel(APP_VERSION, IS_DEV_BUILD, APP_GIT_SHA);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: "P3 Code version information",
    timeout: 1_200,
  });

  return (
    <SidebarMenuItem className="min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={`Copy ${presentation.t3VersionLabel} and ${presentation.p3VersionLabel}`}
              className="flex h-8 w-full min-w-0 cursor-copy items-center gap-1.5 rounded-md px-1 text-left text-3xs leading-8 tracking-tight text-sidebar-muted-foreground/65 outline-hidden ring-ring transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset"
              onClick={() => copyToClipboard(presentation.copyText)}
            >
              <span className="min-w-0 truncate">{presentation.compactLabel}</span>
              {IS_DEV_BUILD ? <ExowattDevBuildPill /> : null}
            </button>
          }
        />
        <TooltipPopup side="top">
          <div className="space-y-0.5 whitespace-nowrap text-left">
            <div>{presentation.t3VersionLabel}</div>
            <div>{presentation.p3VersionLabel}</div>
            <div className="text-muted-foreground">
              {isCopied ? "Copied" : "Click to copy both"}
            </div>
          </div>
        </TooltipPopup>
      </Tooltip>
    </SidebarMenuItem>
  );
}
