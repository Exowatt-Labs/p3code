/**
 * Thread Hub: what this thread produced (outputs) and what it consulted
 * (sources), on a phone.
 *
 * The artifact index rides along with ordinary thread snapshots, so the screen
 * is a pure projection of `thread.artifacts` — grouping and the markdown
 * export live in `./hubModel` and are memoized on the array identity. Live
 * updates arrive through the same subscription the thread detail uses, so
 * there is nothing to pull to refresh.
 *
 * Two sections the web panel has are deliberately absent here: the live-agents
 * roster (mobile has no subagent runtime model yet — the work log is its only
 * subagent surface) and the connectors list (mobile surfaces no MCP auth
 * state). Subagents still appear under Sources, from their artifacts.
 */
import type { StaticScreenProps } from "@react-navigation/native";
import { useNavigation } from "@react-navigation/native";
import type { ThreadArtifact } from "@t3tools/contracts";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Platform, ScrollView, Share, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AndroidHeaderIconButton, AndroidScreenHeader } from "../../components/AndroidScreenHeader";
import { SymbolView, type AppSymbolName } from "../../components/AppSymbol";
import { AppText as Text } from "../../components/AppText";
import { RowPressable } from "../../components/RowPressable";
import { SegmentedControl } from "../../components/SegmentedControl";
import { cn } from "../../lib/cn";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { NativeHeaderToolbar, NativeStackScreenOptions } from "../../native/StackHeader";
import { useSelectedThreadDetail } from "../../state/use-thread-detail";
import {
  buildHubModel,
  hubArtifactHostname,
  hubArtifactsMarkdown,
  type HubTurnFilter,
} from "./hubModel";

/**
 * Reads are the only list that can run long. Capping keeps the scroll view
 * cheap without dragging a virtualizer onto a detail screen; sharing the
 * markdown is the way out for the full set.
 */
const MAX_FILE_READ_ROWS = 200;

/** Stable identity so the model memo survives a thread that has not loaded. */
const NO_ARTIFACTS: readonly ThreadArtifact[] = [];

const TURN_FILTER_OPTIONS = [
  { value: "all", label: "All turns" },
  { value: "current", label: "This turn" },
] as const satisfies readonly { value: HubTurnFilter; label: string }[];

const FILE_GROUP_ICONS: Record<string, AppSymbolName> = {
  code: "chevron.left.forwardslash.chevron.right",
  documents: "doc.text",
  images: "photo",
  other: "folder",
};

function SectionHeader(props: { readonly title: string; readonly count: number }) {
  return (
    <View className="flex-row items-baseline gap-2 px-2">
      <Text className="text-sm font-t3-medium text-foreground-muted">{props.title}</Text>
      <Text className="text-xs tabular-nums text-foreground-tertiary">{props.count}</Text>
    </View>
  );
}

function GroupLabel(props: { readonly children: string }) {
  return (
    <Text className="px-4 pb-1 pt-3 text-2xs font-t3-medium uppercase text-foreground-tertiary">
      {props.children}
    </Text>
  );
}

function HubRow(props: {
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly detail?: string | null;
  readonly count?: number;
  readonly pinned?: boolean;
  readonly monospace?: boolean;
  readonly onPress?: (() => void) | undefined;
}) {
  const body = (
    <View className="min-h-11 flex-row items-center gap-3 px-4 py-2.5">
      <SymbolView
        name={props.icon}
        size={16}
        tintColorClassName="accent-icon-subtle"
        type="monochrome"
      />
      <View className="min-w-0 flex-1">
        <Text
          numberOfLines={1}
          className={cn("text-sm text-foreground", props.monospace && "font-mono text-2xs")}
        >
          {props.label}
        </Text>
        {props.detail ? (
          <Text numberOfLines={1} className="text-2xs text-foreground-tertiary">
            {props.detail}
          </Text>
        ) : null}
      </View>
      {props.pinned ? (
        <SymbolView name="pin" size={13} tintColorClassName="accent-icon" type="monochrome" />
      ) : null}
      {props.count !== undefined && props.count > 1 ? (
        <Text className="text-2xs tabular-nums text-foreground-tertiary">×{props.count}</Text>
      ) : null}
      {props.onPress ? (
        <SymbolView
          name="chevron.right"
          size={13}
          tintColorClassName="accent-icon-subtle"
          type="monochrome"
        />
      ) : null}
    </View>
  );

  if (!props.onPress) {
    return body;
  }

  return (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
    >
      {body}
    </RowPressable>
  );
}

function HubCard(props: { readonly children: ReactNode }) {
  return (
    <View className="overflow-hidden rounded-[24px] border-continuous bg-card">
      {props.children}
    </View>
  );
}

type ThreadHubScreenProps = StaticScreenProps<{
  readonly environmentId: string;
  readonly threadId: string;
}>;

export function ThreadHubScreen(props: ThreadHubScreenProps) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const thread = useSelectedThreadDetail();
  const [turnFilter, setTurnFilter] = useState<HubTurnFilter>("all");
  const [fileReadsOpen, setFileReadsOpen] = useState(false);

  const artifacts = thread?.artifacts ?? NO_ARTIFACTS;
  const latestTurnId = thread?.latestTurn?.turnId ?? null;
  const threadTitle = thread?.title ?? "Thread";
  const model = useMemo(
    () => buildHubModel(artifacts, { turnFilter, latestTurnId }),
    [artifacts, latestTurnId, turnFilter],
  );

  const openUrl = useCallback((artifact: ThreadArtifact) => {
    if (!artifact.url) {
      return undefined;
    }
    const url = artifact.url;
    const target = artifact.kind === "pull-request" ? "pull-request" : "markdown-link";
    return () => void tryOpenExternalUrl(url, target);
  }, []);

  const openFile = useCallback(
    (artifact: ThreadArtifact) => {
      const path = artifact.path;
      if (path === undefined) {
        return undefined;
      }
      const segments = path.split("/").filter((segment) => segment.length > 0);
      if (segments.length === 0) {
        return undefined;
      }
      return () =>
        navigation.navigate("ThreadFile", {
          environmentId: props.route.params.environmentId,
          threadId: props.route.params.threadId,
          path: segments,
        });
    },
    [navigation, props.route.params.environmentId, props.route.params.threadId],
  );

  const shareMarkdown = useCallback(() => {
    void Share.share({
      message: hubArtifactsMarkdown(model, { threadTitle, turnFilter }),
      title: `${threadTitle} — outputs & sources`,
    }).catch(() => {
      // The user dismissing the sheet is not a failure worth reporting.
    });
  }, [model, threadTitle, turnFilter]);

  const { outputs, sources } = model;
  const hiddenByTurnFilter = turnFilter === "current" && model.totalAllTurns > 0;

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      {Platform.OS === "android" ? (
        <>
          <NativeStackScreenOptions options={{ headerShown: false }} />
          <AndroidScreenHeader
            title="Hub"
            subtitle={threadTitle}
            onBack={() => navigation.goBack()}
            trailing={
              <AndroidHeaderIconButton
                accessibilityLabel="Share as markdown"
                icon="tray.and.arrow.up"
                onPress={shareMarkdown}
              />
            }
          />
        </>
      ) : (
        <NativeHeaderToolbar placement="right">
          <NativeHeaderToolbar.Button
            accessibilityLabel="Share as markdown"
            icon="square.and.arrow.up"
            onPress={shareMarkdown}
          />
        </NativeHeaderToolbar>
      )}
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1"
        contentContainerClassName="gap-5 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <SegmentedControl
          options={TURN_FILTER_OPTIONS}
          selected={turnFilter}
          onSelect={setTurnFilter}
          size="compact"
        />

        {model.total === 0 ? (
          <View className="items-center gap-3 px-6 py-14">
            <SymbolView name="cube" size={30} tintColorClassName="accent-icon-subtle" />
            <Text className="text-center text-lg font-t3-bold text-foreground">
              {hiddenByTurnFilter ? "Nothing from this turn yet" : "Nothing here yet"}
            </Text>
            <Text className="text-center text-sm leading-normal text-foreground-muted">
              {hiddenByTurnFilter
                ? "Switch to All turns to see everything this thread has produced."
                : "Files the agent writes, pull requests, previews, and the pages, tools and skills it consults collect here as the thread works."}
            </Text>
          </View>
        ) : null}

        {outputs.total > 0 ? (
          <View className="gap-2">
            <SectionHeader title="Outputs" count={outputs.total} />
            <HubCard>
              {outputs.files.map((group) => (
                <View key={group.id}>
                  <GroupLabel>{group.label}</GroupLabel>
                  {group.artifacts.map((artifact) => (
                    <HubRow
                      key={artifact.key}
                      count={artifact.count}
                      icon={FILE_GROUP_ICONS[group.id] ?? "folder"}
                      label={artifact.path ?? artifact.label}
                      monospace
                      onPress={openFile(artifact)}
                      pinned={artifact.pinned}
                    />
                  ))}
                </View>
              ))}
              {outputs.pullRequests.length > 0 ? (
                <View>
                  <GroupLabel>Pull requests</GroupLabel>
                  {outputs.pullRequests.map((artifact) => (
                    <HubRow
                      key={artifact.key}
                      detail={artifact.detail ?? hubArtifactHostname(artifact.url)}
                      icon="arrow.triangle.pull"
                      label={artifact.label}
                      onPress={openUrl(artifact)}
                      pinned={artifact.pinned}
                    />
                  ))}
                </View>
              ) : null}
              {outputs.previews.length > 0 ? (
                <View>
                  <GroupLabel>Previews</GroupLabel>
                  {outputs.previews.map((artifact) => (
                    <HubRow
                      key={artifact.key}
                      detail={hubArtifactHostname(artifact.url)}
                      icon="eye"
                      label={artifact.label}
                      onPress={openUrl(artifact)}
                      pinned={artifact.pinned}
                    />
                  ))}
                </View>
              ) : null}
              {outputs.attachments.length > 0 ? (
                <View>
                  <GroupLabel>Attachments</GroupLabel>
                  {outputs.attachments.map((artifact) => (
                    <HubRow
                      key={artifact.key}
                      icon="doc.text"
                      label={artifact.label}
                      pinned={artifact.pinned}
                    />
                  ))}
                </View>
              ) : null}
            </HubCard>
          </View>
        ) : null}

        {sources.total > 0 ? (
          <View className="gap-2">
            <SectionHeader title="Sources" count={sources.total} />
            <HubCard>
              {sources.links.length > 0 ? (
                <View>
                  <GroupLabel>Links</GroupLabel>
                  {sources.links.map((artifact) => (
                    <HubRow
                      key={artifact.key}
                      count={artifact.count}
                      detail={hubArtifactHostname(artifact.url)}
                      icon="link"
                      label={artifact.label}
                      onPress={openUrl(artifact)}
                      pinned={artifact.pinned}
                    />
                  ))}
                </View>
              ) : null}
              {sources.searches.length > 0 ? (
                <View>
                  <GroupLabel>Searches</GroupLabel>
                  {sources.searches.map((artifact) => (
                    <HubRow
                      key={artifact.key}
                      count={artifact.count}
                      icon="magnifyingglass"
                      label={artifact.detail ?? artifact.label}
                      pinned={artifact.pinned}
                    />
                  ))}
                </View>
              ) : null}
              {sources.mcpServers.length > 0 ? (
                <View>
                  <GroupLabel>MCP tools</GroupLabel>
                  {sources.mcpServers.map((group) => (
                    <View key={group.server} className="px-4 py-2.5">
                      <View className="flex-row items-center gap-3">
                        <SymbolView
                          name="point.3.connected.trianglepath.dotted"
                          size={16}
                          tintColorClassName="accent-icon-subtle"
                          type="monochrome"
                        />
                        <Text numberOfLines={1} className="min-w-0 flex-1 text-sm text-foreground">
                          {group.server}
                        </Text>
                        {group.pinned ? (
                          <SymbolView
                            name="pin"
                            size={13}
                            tintColorClassName="accent-icon"
                            type="monochrome"
                          />
                        ) : null}
                        <Text className="text-2xs tabular-nums text-foreground-tertiary">
                          ×{group.count}
                        </Text>
                      </View>
                      <View className="mt-1.5 flex-row flex-wrap gap-1.5 pl-7">
                        {group.tools.map((entry) => (
                          <View
                            key={entry.artifact.key}
                            className="rounded-full border-continuous bg-subtle px-2 py-0.5"
                          >
                            <Text className="font-mono text-2xs text-foreground-muted">
                              {entry.tool}
                              {entry.count > 1 ? ` ×${entry.count}` : ""}
                            </Text>
                          </View>
                        ))}
                      </View>
                    </View>
                  ))}
                </View>
              ) : null}
              {sources.skills.length > 0 ? (
                <View>
                  <GroupLabel>Skills</GroupLabel>
                  {sources.skills.map((artifact) => (
                    <HubRow
                      key={artifact.key}
                      count={artifact.count}
                      icon={{ ios: "sparkles", android: "auto_awesome" }}
                      label={artifact.detail ?? artifact.label}
                      pinned={artifact.pinned}
                    />
                  ))}
                </View>
              ) : null}
              {sources.subagents.length > 0 ? (
                <View>
                  <GroupLabel>Subagents</GroupLabel>
                  {sources.subagents.map((artifact) => (
                    <HubRow
                      key={artifact.key}
                      icon="brain"
                      label={artifact.label}
                      pinned={artifact.pinned}
                    />
                  ))}
                </View>
              ) : null}
              {sources.fileReads.length > 0 ? (
                <View>
                  <RowPressable
                    accessibilityRole="button"
                    accessibilityLabel={`${fileReadsOpen ? "Hide" : "Show"} the ${sources.fileReads.length} files this thread read`}
                    onPress={() => setFileReadsOpen((open) => !open)}
                  >
                    <View className="min-h-11 flex-row items-center gap-3 px-4 py-2.5">
                      <SymbolView
                        name={fileReadsOpen ? "chevron.down" : "chevron.right"}
                        size={14}
                        tintColorClassName="accent-icon-subtle"
                        type="monochrome"
                      />
                      <Text className="text-sm text-foreground-muted">
                        {sources.fileReads.length}{" "}
                        {sources.fileReads.length === 1 ? "file" : "files"} read
                      </Text>
                    </View>
                  </RowPressable>
                  {fileReadsOpen ? (
                    <>
                      {sources.fileReads.slice(0, MAX_FILE_READ_ROWS).map((artifact) => (
                        <HubRow
                          key={artifact.key}
                          count={artifact.count}
                          icon="doc.text"
                          label={artifact.path ?? artifact.label}
                          monospace
                          onPress={openFile(artifact)}
                          pinned={artifact.pinned}
                        />
                      ))}
                      {sources.fileReads.length > MAX_FILE_READ_ROWS ? (
                        <Text className="px-4 py-2 text-2xs text-foreground-tertiary">
                          Showing the {MAX_FILE_READ_ROWS} most recent of {sources.fileReads.length}
                          . Share as markdown for the full list.
                        </Text>
                      ) : null}
                    </>
                  ) : null}
                </View>
              ) : null}
            </HubCard>
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}
