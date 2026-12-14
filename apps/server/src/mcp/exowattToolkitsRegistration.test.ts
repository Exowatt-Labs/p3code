// exowatt: P3-owned since upstream deleted toolkits/worktree/registration.test.ts. It is the only
// proof that McpHttpServer.layer (with layerExowattToolkits) builds and lists every P3 tool.
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as ServerConfig from "../config.ts";
import { expect, it } from "@effect/vitest";
import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as PullRequestReviewGuideService from "../pullRequest/PullRequestReviewGuideService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
// exowatt: services the P3 toolkits declare.
import * as CheckpointDiffQuery from "../checkpointing/CheckpointDiffQuery.ts";
import * as DirectEndpoints from "../environment/DirectEndpoints.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as EnvironmentTheme from "../environmentTheme.ts";
import * as ExowattConnectorAutoConnect from "../exowattConnectorAutoConnect.ts";
import * as ExowattThreadHubStore from "../exowattThreadHub/ExowattThreadHubStore.ts";
import * as ExowattThreadSignalStore from "../exowattThreadSignals/ExowattThreadSignalStore.ts";
import * as ExowattThreadWatch from "../exowattThreadWatch/ExowattThreadWatch.ts";
import * as ExowattPush from "../exowattPush/ExowattPush.ts";
import * as ExternalLauncher from "../process/externalLauncher.ts";
import * as FeadsBridge from "../feads/FeadsBridge.ts";
import * as FeadsService from "../feads/FeadsService.ts";
import * as PeerEnvironments from "../exowattPeerEnvironments/PeerEnvironments.ts";
import * as HarnessLaunchEnvironment from "../provider/HarnessLaunchEnvironment.ts";
import * as Keybindings from "../keybindings.ts";
import * as ProviderMaintenanceRunner from "../provider/providerMaintenanceRunner.ts";
import * as RemoteOpenTargets from "../environment/RemoteOpenTargets.ts";
import * as UsageLimitSources from "../usage/UsageLimitSources.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as McpHttpServer from "./McpHttpServer.ts";
import { EXOWATT_MCP_TOOL_NAMES } from "./McpToolVisibility.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as PreviewAutomationBroker from "./PreviewAutomationBroker.ts";
import * as PreviewBrowser from "../preview/PreviewBrowser.ts";
// Services upstream's own toolkits now require.
import * as AssetSigner from "../assets/AssetSigner.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as FeedbackStore from "../feedback/FeedbackStore.ts";
import * as GitManager from "../git/GitManager.ts";
import * as IssueService from "../issue/IssueService.ts";
import * as McpSignIn from "../mcpApps/McpSignIn.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ThreadImportService from "../orchestration-v2/ThreadImportService.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as HandoffImport from "../peer/handoff/HandoffImport.ts";
import * as ThreadHandoff from "../peer/handoff/ThreadHandoff.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";

const layerStubServices = Layer.mergeAll(
  Layer.mock(PullRequestService.PullRequestService)({}),
  Layer.mock(Orchestrator.OrchestratorV2)({}),
  Layer.mock(ProjectionStore.ProjectionStoreV2)({ getThreadShell: () => Effect.succeed(null) }),
  Layer.mock(DeviceService.DeviceService)({}),
  Layer.mock(ThreadManagementService.ThreadManagementService)({}),
  Layer.mock(ProviderRegistry.ProviderRegistry)({}),
  Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
  Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
  Layer.mock(SecretRequests.SecretRequests)({}),
  Layer.mock(ProjectService.ProjectService)({}),
  Layer.mock(PullRequestReviewGuideService.PullRequestReviewGuideService)({}),
  // Thread signals on, so the gated signal tools are listed too.
  ServerSettings.layerTest({ exowattThreadSignals: true }),
  Layer.mock(GitWorkflowService.GitWorkflowService)({}),
  Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({}),
  Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({}),
  Layer.mock(GitVcsDriver.GitVcsDriver)({}),
  Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
  Layer.mock(PreviewManager.PreviewManager)({}),
  Layer.mock(ServerSecretStore.ServerSecretStore)({}),
  Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({}),
  Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
  Layer.mock(ThreadSearch.ThreadSearch)({}),
  // exowatt: the P3 toolkits register on the same server.
  Layer.mock(CheckpointDiffQuery.CheckpointDiffQuery)({}),
  Layer.mock(DirectEndpoints.DirectEndpoints)({}),
  Layer.mock(EnvironmentAuth.EnvironmentAuth)({}),
  Layer.mock(EnvironmentTheme.EnvironmentThemeService)({}),
  Layer.mock(ExowattConnectorAutoConnect.ExowattConnectorAutoConnect)({}),
  Layer.mock(ExowattThreadHubStore.ExowattThreadHubStore)({}),
  Layer.mock(ExowattThreadSignalStore.ExowattThreadSignalStore)({}),
  Layer.mock(ExowattThreadWatch.ExowattThreadWatch)({}),
  Layer.mock(ExowattPush.ExowattPush)({}),
  Layer.mock(ExternalLauncher.ExternalLauncher)({}),
  Layer.mock(FeadsBridge.FeadsBridge)({}),
  Layer.mock(FeadsService.FeadsService)({}),
  Layer.mock(PeerEnvironments.PeerEnvironments)({}),
  Layer.mock(HarnessLaunchEnvironment.HarnessLaunchEnvironment)({
    forChild: (overlay) => ({ ...process.env, ...overlay }),
  }),
  Layer.mock(Keybindings.Keybindings)({}),
  Layer.mock(ProviderMaintenanceRunner.ProviderMaintenanceRunner)({}),
  Layer.mock(RemoteOpenTargets.RemoteOpenTargets)({}),
  Layer.mock(UsageLimitSources.UsageLimitSources)({}),
  Layer.mock(AssetSigner.AssetSigner)({}),
  Layer.mock(PeerForwarding.PeerForwarding)({}),
  Layer.mock(PeerLinkRequests.PeerLinkRequests)({}),
  Layer.mock(PeerLinks.PeerLinks)({}),
  Layer.mock(RemoteDelegation.RemoteDelegation)({}),
  Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
  Layer.mock(FeedbackStore.FeedbackStore)({}),
  Layer.mock(GitManager.GitManager)({}),
  Layer.mock(HandoffImport.HandoffImport)({}),
  Layer.mock(HostResources.HostResources)({}),
  Layer.mock(IssueService.IssueService)({}),
  Layer.mock(McpSignIn.McpSignIn)({}),
  Layer.mock(MilestoneHub.MilestoneHub)({}),
  Layer.mock(TaskFolders.TaskFolders)({}),
  Layer.mock(ThreadHandoff.ThreadHandoff)({}),
  Layer.mock(ThreadImportService.ThreadImportService)({}),
  Layer.mock(ThreadIssueService.ThreadIssueService)({}),
  ThreadViewers.layer,
  Layer.mock(Workflows.Workflows)({}),
  Layer.mock(WorkspaceFolders.WorkspaceFolders)({}),
  DocumentText.layer.pipe(Layer.provide(NodeServices.layer)),
  McpProviderSessions.layer,
);

const ToolsListPayload = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.Struct({
      tools: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          inputSchema: Schema.Struct({ type: Schema.optional(Schema.String) }),
          annotations: Schema.optional(
            Schema.Struct({
              readOnlyHint: Schema.optional(Schema.Boolean),
              destructiveHint: Schema.optional(Schema.Boolean),
              openWorldHint: Schema.optional(Schema.Boolean),
            }),
          ),
        }),
      ),
    }),
  }),
);
const decodeToolsListPayload = Schema.decodeUnknownEffect(ToolsListPayload);

it.effect("production mcp layer lists the P3 toolkits beside upstream tools over http", () =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* HttpRouter.serve(McpHttpServer.layer, {
        disableListenLog: true,
        disableLogger: true,
      }).pipe(
        Layer.provide(PreviewAutomationBroker.layer),
        Layer.provide(PreviewBrowser.layer),
        Layer.provide(layerStubServices),
        Layer.build,
      );

      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const credential = yield* registry.issue({
        threadId: ThreadId.make("thread-scratch"),
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      });

      const httpClient = yield* HttpClient.HttpClient;
      const auth = credential.config.authorizationHeader;
      const initResponse = yield* httpClient.post("/mcp", {
        headers: {
          accept: "application/json, text/event-stream",
          authorization: auth,
        },
        body: HttpBody.text(
          `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"scratch","version":"1.0.0"}}}`,
          "application/json",
        ),
      });
      expect(initResponse.status).toBe(200);
      const sessionId = initResponse.headers["mcp-session-id"];

      const listResponse = yield* httpClient.post("/mcp", {
        headers: {
          accept: "application/json, text/event-stream",
          authorization: auth,
          "mcp-protocol-version": "2025-06-18",
          ...(sessionId ? { "mcp-session-id": sessionId } : {}),
        },
        body: HttpBody.text(
          `{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}`,
          "application/json",
        ),
      });
      const bodyText = yield* listResponse.text;
      const payload = yield* decodeToolsListPayload(bodyText.match(/\{.*\}/s)![0]);
      const tools = payload.result.tools;
      const toolNames = tools.map((tool) => tool.name);
      expect(toolNames).toContain("t3_worktree_handoff");
      expect(toolNames).toContain("t3_worktree_status");
      expect(toolNames).toContain("preview_status");
      expect(toolNames).toContain("delegate_task");
      for (const name of EXOWATT_MCP_TOOL_NAMES) {
        expect(toolNames, `P3 tool ${name}`).toContain(name);
      }

      const handoff = tools.find((tool) => tool.name === "t3_worktree_handoff");
      expect(handoff?.annotations?.readOnlyHint).toBe(false);
      expect(handoff?.annotations?.destructiveHint).toBe(true);
      expect(handoff?.annotations?.openWorldHint).toBe(true);
      const status = tools.find((tool) => tool.name === "t3_worktree_status");
      expect(status?.annotations?.readOnlyHint).toBe(true);
      expect(status?.annotations?.destructiveHint).toBe(false);

      // MCP requires every tool input schema to be a top-level object schema.
      // A non-object schema (e.g. the anyOf produced by an empty
      // Schema.Struct({})) makes clients reject the entire server.
      for (const tool of tools) {
        expect(tool.inputSchema.type, `inputSchema.type of ${tool.name}`).toBe("object");
      }
    }),
  ).pipe(
    Effect.provide(
      McpSessionRegistry.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            NodeHttpServer.layerTest,
            NodeCrypto.layer,
            Layer.mock(ServerEnvironment.ServerEnvironment)({
              getEnvironmentId: Effect.succeed("environment-scratch" as never),
            }),
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-exowatt-mcp-" }).pipe(
              Layer.provide(NodeServices.layer),
            ),
            NodeServices.layer,
          ),
        ),
      ),
    ),
  ),
);
