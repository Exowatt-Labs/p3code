import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
  type DiscoveredLocalServer,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { isLoopbackHost } from "@t3tools/shared/preview";
import { T, useGT, Var } from "gt-react";
import { m } from "~/i18n/messages";
import { CableIcon, GlobeIcon, SquareIcon } from "lucide-react";
import { type MouseEvent, useState } from "react";

import {
  resolveExternalServerUrl,
  tunnelsEnvironmentLoopback,
} from "../../browser/browserTargetResolver";
import { readLocalApi } from "../../localApi";
import { cn, isMacPlatform } from "../../lib/utils";
import { useThreadDiscoveredPorts } from "../../portDiscoveryState";
import { useEnvironment } from "../../state/environments";
import {
  canForwardPorts,
  findPortForward,
  forwardedUrl,
  forwardPort,
  stopPortForward,
  useForwardLocality,
  usePortForwards,
} from "../../state/portForwards";
import { previewEnvironment } from "../../state/preview";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { openDiscoveredPort } from "../preview/openDiscoveredPort";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "../ui/tooltip";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { THREAD_DETAILS_PANEL_ICON_CLASS } from "./threadDetailsPanelStyles";

const SERVER_PAGE_COUNT = 3;

const serverKey = (server: DiscoveredLocalServer) => `${server.pid}:${server.port}`;

interface ThreadServersPanelProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

/** Local servers the thread's terminals and agent started. Hidden while none run. */
export function ThreadServersPanel(props: ThreadServersPanelProps) {
  return (
    // Adjacent rows share the hover delay, so the next row's tooltip opens at once.
    <TooltipProvider>
      <ThreadServersList key={`${props.environmentId}:${props.threadId}`} {...props} />
    </TooltipProvider>
  );
}

function ThreadServersList(props: ThreadServersPanelProps) {
  const gt = useGT();
  const servers = useThreadDiscoveredPorts(props);
  const canOpen = useEnvironmentScope(props.environmentId, AuthPreviewOperateScope);
  const canStop = useAtomValue(
    previewEnvironment.stopLocalServer.permissionAtom(props.environmentId),
  );
  const environment = useEnvironment(props.environmentId);
  const supportsStop = environment?.serverConfig?.environment.capabilities.localServerStop === true;
  const forwards = usePortForwards();
  const forwardable =
    useEnvironmentScope(props.environmentId, AuthTerminalOperateScope) &&
    environment?.connection.phase === "connected" &&
    canForwardPorts(environment);
  const locality = useForwardLocality(forwardable ? props.environmentId : null);
  const canForward = locality === "remote";
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const stopServer = useAtomCommand(previewEnvironment.stopLocalServer, {
    label: "thread server stop",
  });
  const [stoppingKey, setStoppingKey] = useState<string | null>(null);
  const [forwardingPort, setForwardingPort] = useState<number | null>(null);
  const [visibleCount, setVisibleCount] = useState(SERVER_PAGE_COUNT);

  if (servers.length === 0) return null;
  const externalClickLabel = isMacPlatform(navigator.platform) ? "⌘-click" : "Ctrl-click";
  const threadRef = scopeThreadRef(props.environmentId, props.threadId);
  const hiddenCount = Math.max(0, servers.length - visibleCount);

  const reportFailure = (title: string, error: unknown) => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: thrownErrorMessage(error, m) ?? String(error),
      }),
    );
  };

  const open = async (server: DiscoveredLocalServer, event: MouseEvent<HTMLElement>) => {
    if (event.button > 1) return;
    // Like links: modified and middle clicks go to the system browser.
    if (event.metaKey || event.ctrlKey || event.button === 1) {
      event.preventDefault();
      // This machine's browser reaches another environment's loopback only through a forward.
      // Starting a forward runs the probe; only a confirmed local environment opens directly.
      const forwarding = forwardable && locality !== "local";
      const url = forwarding
        ? await forwardPort(props.environmentId, server.port).then(
            (forward) => forwardedUrl(forward, server.url),
            (error: unknown) => {
              reportFailure(gt`Could not forward port ${{ port: server.port }}`, error);
              return null;
            },
          )
        : resolveExternalServerUrl(props.environmentId, server.url);
      if (url === null) return;
      // Without a forward, a remote environment's localhost would open this machine's instead.
      if (
        !forwarding &&
        locality !== "local" &&
        tunnelsEnvironmentLoopback(environment?.entry.target) &&
        isLoopbackHost(new URL(url).hostname)
      ) {
        reportFailure(
          gt`Unable to open in browser`,
          new Error(
            gt`localhost:${{ port: server.port }} runs on another machine, and port forwarding isn't available for it right now.`,
          ),
        );
        return;
      }
      await readLocalApi()
        ?.shell.openExternal(url)
        .catch((error: unknown) => reportFailure(gt`Unable to open in browser`, error));
      return;
    }
    const result = await openDiscoveredPort({ threadRef, port: server, openPreview });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportFailure(gt`Unable to open preview`, squashAtomCommandFailure(result));
    }
  };

  const stop = async (server: DiscoveredLocalServer) => {
    if (server.pid === null || stoppingKey !== null) return;
    setStoppingKey(serverKey(server));
    const result = await stopServer({
      environmentId: props.environmentId,
      input: { pid: server.pid, port: server.port },
    });
    setStoppingKey(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportFailure(gt`Could not stop server`, squashAtomCommandFailure(result));
    }
  };

  const toggleForward = async (server: DiscoveredLocalServer, forwarded: boolean) => {
    if (forwardingPort !== null) return;
    setForwardingPort(server.port);
    await (
      forwarded
        ? stopPortForward(props.environmentId, server.port)
        : forwardPort(props.environmentId, server.port)
    ).catch((error: unknown) =>
      reportFailure(gt`Could not forward port ${{ port: server.port }}`, error),
    );
    setForwardingPort(null);
  };

  return (
    <ThreadDetailsSection
      headingId="thread-details-servers-heading"
      title={gt`Ports`}
      data-thread-servers-panel
    >
      <ul className="m-0 list-none p-0">
        {servers.slice(0, visibleCount).map((server, index) => {
          const key = serverKey(server);
          const stoppable = canStop && supportsStop && server.pid !== null;
          const forward = findPortForward(forwards, props.environmentId, server.port);
          const actionCount = Number(stoppable) + Number(canForward);
          const source =
            server.terminal === null
              ? gt({ context: "who started a dev server" })`the agent`
              : gt({ context: "who started a dev server" })`a terminal`;
          return (
            <li
              key={key}
              // Rows past the first page come from Show more and grow open (index.css expand-in).
              className={cn(
                "group relative flex items-center rounded-lg",
                index >= SERVER_PAGE_COUNT && "expand-in",
              )}
            >
              <Tooltip>
                <TooltipTrigger
                  delay={200}
                  render={
                    <ThreadDetailsControl
                      size="sm"
                      variant="ghost"
                      part="row"
                      aria-label={gt`${{ name: server.processName ?? "Server" }} on localhost:${{ port: server.port }}, started by ${{ source }}`}
                      disabled={!canOpen}
                      onClick={(event) => void open(server, event)}
                      onAuxClick={(event) => void open(server, event)}
                    />
                  }
                >
                  <GlobeIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                  <span className="min-w-0 flex-1 truncate">
                    {server.processName ?? "localhost"}
                  </span>
                  {/* Moves aside while the actions show, so the port never hides. A forward's
                      action always shows. */}
                  <span
                    className={cn(
                      "shrink-0 text-xs text-muted-foreground tabular-nums",
                      actionCount === 1 &&
                        (forward
                          ? "me-6"
                          : "group-hover:me-6 group-focus-within:me-6 pointer-coarse:me-6 [@media(hover:none)]:me-6"),
                      actionCount === 2 &&
                        (forward
                          ? "me-12"
                          : "group-hover:me-12 group-focus-within:me-12 pointer-coarse:me-12 [@media(hover:none)]:me-12"),
                    )}
                  >
                    :{server.port}
                  </span>
                </TooltipTrigger>
                <TooltipPopup side="left">
                  <span className="block font-medium">
                    <T>
                      localhost:<Var>{server.port}</Var>, started by <Var>{source}</Var>
                    </T>
                  </span>
                  {forward ? (
                    <span className="block text-muted-foreground">
                      <T>
                        Forwarded to localhost:<Var>{forward.localPort}</Var> on this machine.
                      </T>
                    </span>
                  ) : null}
                  <span className="block text-muted-foreground">
                    <T>
                      Open in the browser panel. <Var>{externalClickLabel}</Var> for your browser.
                    </T>
                  </span>
                </TooltipPopup>
              </Tooltip>
              {actionCount > 0 ? (
                <div
                  className={cn(
                    "absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5",
                    // A forward stays visible: it holds a port on this machine.
                    !forward &&
                      "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100",
                  )}
                >
                  {canForward ? (
                    <SharedTooltipTrigger
                      render={
                        <ThreadDetailsControl
                          size="icon-xs"
                          variant="ghost"
                          part="icon"
                          aria-pressed={forward !== undefined}
                          aria-label={
                            forward
                              ? gt`Stop forwarding localhost:${{ port: server.port }}`
                              : gt`Forward localhost:${{ port: server.port }} to this machine`
                          }
                          disabled={forwardingPort !== null}
                          onClick={() => void toggleForward(server, forward !== undefined)}
                        />
                      }
                      label={
                        forward ? (
                          <T>
                            Forwarded to localhost:<Var>{forward.localPort}</Var> on this machine.
                            Click to stop.
                          </T>
                        ) : (
                          <T>Forward to this machine, for any app here</T>
                        )
                      }
                      side="left"
                    >
                      {forwardingPort === server.port ? (
                        <Spinner aria-hidden size="xs" />
                      ) : (
                        <CableIcon
                          aria-hidden
                          className={cn("size-3.5", forward && "text-primary")}
                        />
                      )}
                    </SharedTooltipTrigger>
                  ) : null}
                  {stoppable ? (
                    <SharedTooltipTrigger
                      render={
                        <ThreadDetailsControl
                          size="icon-xs"
                          variant="ghost"
                          part="icon"
                          tone="destructive"
                          aria-label={gt`Stop localhost:${{ port: server.port }}`}
                          disabled={stoppingKey !== null}
                          onClick={() => void stop(server)}
                        />
                      }
                      label={
                        <>
                          <T>Stop server</T>
                        </>
                      }
                      side="left"
                    >
                      {stoppingKey === key ? (
                        <Spinner aria-hidden size="xs" />
                      ) : (
                        <SquareIcon aria-hidden className="size-3.5 fill-current" />
                      )}
                    </SharedTooltipTrigger>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {servers.length > SERVER_PAGE_COUNT ? (
        <ThreadDetailsControl
          variant="ghost"
          size="sm"
          onClick={() =>
            setVisibleCount(hiddenCount > 0 ? visibleCount + SERVER_PAGE_COUNT : SERVER_PAGE_COUNT)
          }
          part="more"
          tone="muted"
        >
          {hiddenCount > 0 ? (
            <T>
              Show <Var>{Math.min(hiddenCount, SERVER_PAGE_COUNT)}</Var> more
            </T>
          ) : (
            <T>Show less</T>
          )}
        </ThreadDetailsControl>
      ) : null}
    </ThreadDetailsSection>
  );
}
