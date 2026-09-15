import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  EXOWATT_THREADS_MCP_CAPABILITY,
  EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import type * as Types from "effect/Types";
import { McpProtocol, McpSchema, McpServer, Tool } from "effect/unstable/ai";
import { HttpBody, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";

import packageJson from "../../package.json" with { type: "json" };
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import { isMcpToolVisibleToScope } from "./McpToolVisibility.ts";
import * as PreviewAutomationBroker from "./PreviewAutomationBroker.ts";
import { ClientSettingsToolkitHandlersLive } from "./toolkits/clientSettings/handlers.ts";
import { ClientSettingsToolkit } from "./toolkits/clientSettings/tools.ts";
import { ThreadsToolkitHandlersLive } from "./toolkits/threads/handlers.ts";
import { ThreadsToolkit } from "./toolkits/threads/tools.ts";
import { HarnessToolkitHandlersLive } from "./toolkits/harness/handlers.ts";
import { HarnessToolkit } from "./toolkits/harness/tools.ts";
import {
  PreviewSnapshotToolkitHandlersLive,
  PreviewStandardToolkitHandlersLive,
} from "./toolkits/preview/handlers.ts";
import { SettingsToolkitHandlersLive } from "./toolkits/settings/handlers.ts";
import { SettingsToolkit } from "./toolkits/settings/tools.ts";
import {
  PreviewSnapshotTool,
  PreviewSnapshotToolkit,
  PreviewStandardToolkit,
} from "./toolkits/preview/tools.ts";

const unauthorized = HttpServerResponse.jsonUnsafe(
  {
    error: "invalid_mcp_credential",
    message: "A valid provider-scoped MCP bearer credential is required.",
  },
  {
    status: 401,
    headers: {
      "cache-control": "no-store",
      "www-authenticate": "Bearer",
    },
  },
);

type AuthenticatedHttpEffect = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  Types.unhandled,
  McpInvocationContext.McpInvocationContext
>;

type McpAuthMiddleware = (
  httpEffect: AuthenticatedHttpEffect,
) => Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  Types.unhandled,
  HttpServerRequest.HttpServerRequest
>;

export const normalizeMcpHttpResponse = (
  response: HttpServerResponse.HttpServerResponse,
): HttpServerResponse.HttpServerResponse => {
  const bodyIsEmpty =
    response.body._tag === "Empty" ||
    (response.body._tag === "Uint8Array" && response.body.contentLength === 0) ||
    (response.body._tag === "Raw" && response.body.contentLength === 0);
  return response.status === 200 && bodyIsEmpty
    ? HttpServerResponse.setStatus(response, 202)
    : response;
};

export { isMcpToolVisibleToScope } from "./McpToolVisibility.ts";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Rewrites the JSON text of a JSON-RPC `tools/list` result so it lists only
 * the tools the scope may call. Returns `null` when the text is not a
 * `tools/list` result or nothing would change, so callers can keep the
 * original response bytes.
 */
export const filterMcpToolsListJson = (
  scope: McpInvocationContext.McpInvocationScope,
  text: string,
): string | null => {
  if (!text.includes('"tools"')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !isRecord(parsed.result) || !Array.isArray(parsed.result.tools)) {
    return null;
  }
  const tools = parsed.result.tools;
  const visible = tools.filter(
    (tool) =>
      !isRecord(tool) || typeof tool.name !== "string" || isMcpToolVisibleToScope(scope, tool.name),
  );
  const variant =
    scope.principal === "provider-session" && scope.agentProfile === "relay"
      ? EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS.relay
      : EXOWATT_THREAD_TOOL_DESCRIPTION_VARIANTS.coordinator;
  let metadataChanged = false;
  const rewritten = visible.map((tool) => {
    if (!isRecord(tool) || typeof tool.name !== "string") return tool;
    const descriptions =
      tool.name === "thread_forward"
        ? {
            description: variant.threadForward,
            textDescription: variant.threadForwardText,
          }
        : tool.name === "thread_create"
          ? {
              description: variant.threadCreate,
              textDescription: variant.threadCreateText,
            }
          : undefined;
    if (!descriptions) return tool;
    metadataChanged = true;
    const inputSchema = isRecord(tool.inputSchema) ? tool.inputSchema : undefined;
    const properties =
      inputSchema && isRecord(inputSchema.properties) ? inputSchema.properties : {};
    const textProperty = isRecord(properties.text) ? properties.text : {};
    return {
      ...tool,
      description: descriptions.description,
      inputSchema: {
        ...inputSchema,
        properties: {
          ...properties,
          text: { ...textProperty, description: descriptions.textDescription },
        },
      },
    };
  });
  if (visible.length === tools.length && !metadataChanged) return null;
  return JSON.stringify({ ...parsed, result: { ...parsed.result, tools: rewritten } });
};

/**
 * Applies {@link filterMcpToolsListJson} to a complete JSON response body. The
 * McpServer HTTP transport answers `tools/list` with a fully materialised
 * `application/json` body (the handler is synchronous), which is the only shape
 * rewritten here; anything else passes through unchanged.
 */
export const filterMcpToolsListResponse = (
  scope: McpInvocationContext.McpInvocationScope,
  response: HttpServerResponse.HttpServerResponse,
): HttpServerResponse.HttpServerResponse => {
  const body = response.body;
  if (body._tag !== "Uint8Array" || !body.contentType.startsWith("application/json")) {
    return response;
  }
  const rewritten = filterMcpToolsListJson(scope, new TextDecoder().decode(body.body));
  if (rewritten === null) return response;
  return HttpServerResponse.setBody(response, HttpBody.text(rewritten, body.contentType));
};

const insufficientScope = HttpServerResponse.jsonUnsafe(
  {
    error: "insufficient_scope",
    message: `The bearer session must hold the ${AuthOrchestrationOperateScope} scope to use the MCP tools.`,
  },
  {
    status: 403,
    headers: {
      "cache-control": "no-store",
      "www-authenticate": `Bearer scope="${AuthOrchestrationOperateScope}"`,
    },
  },
);

/**
 * Exowatt: resolve an ordinary environment-auth bearer session into an MCP
 * scope. This is how a coding agent outside P3 (Claude Code, Cursor, a
 * script) gets the thread tools: `t3 agent token` issues a session, the agent
 * presents it at `/mcp`, and the same session is listed and revocable in the
 * Authorized Clients UI. `orchestration:operate` is the bar — it is what the
 * WebSocket requires to dispatch the same commands these tools wrap.
 */
export const environmentSessionMcpScope = (input: {
  readonly environmentId: EnvironmentId;
  readonly session: EnvironmentAuth.AuthenticatedSession;
  readonly issuedAt: number;
}): McpInvocationContext.McpEnvironmentSessionScope | "insufficient_scope" =>
  input.session.scopes.includes(AuthOrchestrationOperateScope)
    ? {
        principal: "environment-session",
        environmentId: input.environmentId,
        threadId: null,
        sessionId: input.session.sessionId,
        subject: input.session.subject,
        capabilities: new Set<McpInvocationContext.McpCapability>([EXOWATT_THREADS_MCP_CAPABILITY]),
        issuedAt: input.issuedAt,
      }
    : "insufficient_scope";

const makeMcpAuthMiddleware = Effect.gen(function* () {
  const registry = yield* McpSessionRegistry.McpSessionRegistry;
  const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const environmentId = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;

  const resolveEnvironmentSession = (request: HttpServerRequest.HttpServerRequest) =>
    environmentAuth.authenticateHttpRequest(request).pipe(
      Effect.map((session) => ({ _tag: "session" as const, session })),
      Effect.catch((error) =>
        Effect.succeed({
          _tag: "rejected" as const,
          reason: EnvironmentAuth.isServerAuthCredentialError(error)
            ? EnvironmentAuth.serverAuthCredentialReason(error)
            : "internal_error",
        }),
      ),
    );

  const middleware: McpAuthMiddleware = Effect.fn("McpHttpServer.authenticateRequest")(
    function* (httpEffect) {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const authorization = request.headers.authorization;
      const token =
        authorization?.startsWith("Bearer ") === true
          ? authorization.slice("Bearer ".length).trim()
          : "";
      let invocation: McpInvocationContext.McpInvocationScope | undefined =
        yield* registry.resolve(token);
      if (!invocation && token.length > 0) {
        // Not a provider-session credential: try it as an environment session.
        const resolved = yield* resolveEnvironmentSession(request);
        if (resolved._tag === "session") {
          const scope = environmentSessionMcpScope({
            environmentId,
            session: resolved.session,
            issuedAt: yield* Clock.currentTimeMillis,
          });
          if (scope === "insufficient_scope") {
            yield* Effect.logWarning("rejected MCP request from a session without operate scope", {
              sessionId: resolved.session.sessionId,
              subject: resolved.session.subject,
            });
            return insufficientScope;
          }
          invocation = scope;
        }
      }
      if (!invocation) {
        // Without this the only symptom of a dead credential is the agent
        // quietly losing the whole `t3-code` toolkit for the rest of its
        // session, with nothing on the server to explain why.
        yield* Effect.logWarning("rejected MCP request with an unusable credential", {
          reason: token.length === 0 ? "missing_bearer_token" : "unknown_or_expired_token",
        });
        return unauthorized;
      }
      const scope = invocation;
      return yield* httpEffect.pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.map((response) =>
          normalizeMcpHttpResponse(filterMcpToolsListResponse(scope, response)),
        ),
      );
    },
  );
  return middleware;
}).pipe(Effect.withSpan("McpHttpServer.makeAuthMiddleware"));

const McpAuthMiddlewareLive = HttpRouter.middleware<{
  provides: McpInvocationContext.McpInvocationContext;
}>()(makeMcpAuthMiddleware).layer;

const previewSnapshotFailure = <E>(cause: Cause.Cause<E>) => {
  if (Cause.hasInterrupts(cause) || cause.reasons.some(Cause.isDieReason)) {
    return Effect.failCause(cause).pipe(Effect.orDie);
  }
  const failures = cause.reasons.filter(Cause.isFailReason);
  const firstFailure = failures[0]?.error;
  const errorTag =
    typeof firstFailure === "object" &&
    firstFailure !== null &&
    "_tag" in firstFailure &&
    typeof firstFailure._tag === "string"
      ? firstFailure._tag
      : "PreviewSnapshotError";
  const result = new McpSchema.CallToolResult({
    isError: true,
    structuredContent: {
      error: {
        _tag: errorTag,
        operation: "snapshot",
        failureCount: failures.length,
      },
    },
    content: [{ type: "text", text: "Preview snapshot failed." }],
  });
  return Effect.logWarning("preview snapshot failed", {
    operation: "snapshot",
    errorTag,
    failureCount: failures.length,
  }).pipe(Effect.as(result));
};

const registerPreviewSnapshot = Effect.fn("McpHttpServer.registerPreviewSnapshot")(function* () {
  const server = yield* McpServer.McpServer;
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const built = yield* PreviewSnapshotToolkit;
  const tool = PreviewSnapshotTool;
  yield* server.addTool({
    tool: new McpSchema.Tool({
      name: tool.name,
      description: Tool.getDescription(tool),
      inputSchema: Tool.getJsonSchema(tool),
      annotations: {
        ...Context.getOption(tool.annotations, Tool.Title).pipe(
          Option.map((title) => ({ title })),
          Option.getOrUndefined,
        ),
        readOnlyHint: Context.get(tool.annotations, Tool.Readonly),
        destructiveHint: Context.get(tool.annotations, Tool.Destructive),
        idempotentHint: Context.get(tool.annotations, Tool.Idempotent),
        openWorldHint: Context.get(tool.annotations, Tool.OpenWorld),
      },
    }),
    annotations: tool.annotations,
    handle: (payload) =>
      Effect.withFiber((fiber) => {
        const invocation = Context.getUnsafe(
          fiber.context,
          McpInvocationContext.McpInvocationContext,
        );
        return built.handle("preview_snapshot", payload).pipe(
          Stream.unwrap,
          Stream.run(Sink.last()),
          Effect.flatMap(Effect.fromOption),
          Effect.provideService(PreviewAutomationBroker.PreviewAutomationBroker, broker),
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.matchCauseEffect({
            onFailure: previewSnapshotFailure,
            onSuccess: ({ encodedResult }) => {
              const snapshot = encodedResult as {
                readonly screenshot: {
                  readonly mimeType: "image/png";
                  readonly data: string;
                  readonly width: number;
                  readonly height: number;
                };
                readonly [key: string]: unknown;
              };
              const { screenshot, ...page } = snapshot;
              const metadata = {
                ...page,
                screenshot: {
                  mimeType: screenshot.mimeType,
                  width: screenshot.width,
                  height: screenshot.height,
                },
              };
              return Effect.succeed(
                new McpSchema.CallToolResult({
                  isError: false,
                  structuredContent: metadata,
                  content: [
                    { type: "text", text: JSON.stringify(metadata) },
                    ...(payload?.includeImage === false
                      ? []
                      : [
                          {
                            type: "image" as const,
                            data: new Uint8Array(Buffer.from(screenshot.data, "base64")),
                            mimeType: screenshot.mimeType,
                          },
                        ]),
                  ],
                }),
              );
            },
          }),
        );
      }),
  });
});

const PreviewStandardToolkitRegistrationLive = McpServer.toolkit(PreviewStandardToolkit).pipe(
  Layer.provide(PreviewStandardToolkitHandlersLive),
);

const PreviewSnapshotRegistrationLive = Layer.effectDiscard(registerPreviewSnapshot()).pipe(
  Layer.provide(PreviewSnapshotToolkitHandlersLive),
);

export const PreviewToolkitRegistrationLive = Layer.mergeAll(
  PreviewStandardToolkitRegistrationLive,
  PreviewSnapshotRegistrationLive,
);

// Exowatt: Threads relay tools. Registered for every session; each
// handler checks the "command-center" capability on the credential, so an
// ordinary provider session that lists them gets a clear refusal, not access.
export const ThreadsToolkitRegistrationLive = McpServer.toolkit(ThreadsToolkit).pipe(
  Layer.provide(ThreadsToolkitHandlersLive),
);

/** @deprecated Use ThreadsToolkitRegistrationLive. */
export const CommandCenterToolkitRegistrationLive = ThreadsToolkitRegistrationLive;

// Exowatt: client-settings push. Each handler requires the "command-center"
// capability, which every P3-issued credential carries.
export const ClientSettingsToolkitRegistrationLive = McpServer.toolkit(ClientSettingsToolkit).pipe(
  Layer.provide(ClientSettingsToolkitHandlersLive),
);

// Exowatt: harness, connector and feads tools. Each handler requires the
// "command-center" capability; in-app agents may reconfigure their own harness.
export const HarnessToolkitRegistrationLive = McpServer.toolkit(HarnessToolkit).pipe(
  Layer.provide(HarnessToolkitHandlersLive),
);

// Exowatt: the Settings tools. Each handler requires the "command-center"
// capability, so a credential minted without it gets a clear refusal.
export const SettingsToolkitRegistrationLive = McpServer.toolkit(SettingsToolkit).pipe(
  Layer.provide(SettingsToolkitHandlersLive),
);

const McpTransportLive = McpServer.layerHttp({
  // Exowatt: what an MCP client shows as the server's identity.
  name: "P3 Code",
  version: packageJson.version,
  path: "/mcp",
  protocols: [McpProtocol.v2025_06_18],
}).pipe(Layer.provide(McpAuthMiddlewareLive));

export const layer = Layer.mergeAll(
  PreviewToolkitRegistrationLive,
  ThreadsToolkitRegistrationLive,
  ClientSettingsToolkitRegistrationLive,
  HarnessToolkitRegistrationLive,
  SettingsToolkitRegistrationLive,
).pipe(Layer.provideMerge(McpTransportLive));
