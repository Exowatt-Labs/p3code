import {
  type AuthSessionId,
  type EnvironmentId,
  PreviewAutomationUnavailableError,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

// Exowatt: "command-center" is granted to Command Center relay sessions (see
// toolkits/commandCenter) and to environment-auth bearer sessions that hold
// `orchestration:operate` (McpHttpServer). Provider sessions also carry their
// agent profile so tools/list can describe relay and coordinator behavior
// correctly.
export type McpCapability = "preview" | "command-center";
export type McpAgentProfile = "relay" | "standard";

interface McpInvocationScopeBase {
  readonly environmentId: EnvironmentId;
  readonly capabilities: ReadonlySet<McpCapability>;
  readonly issuedAt: number;
}

/** A credential the server issued to one provider session, bound to the thread it runs. */
export interface McpProviderSessionScope extends McpInvocationScopeBase {
  readonly principal: "provider-session";
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly agentProfile: McpAgentProfile;
}

/**
 * Exowatt: an ordinary environment-auth bearer session — a coding agent or
 * script holding a token from `t3 agent token` / `t3 auth session issue`. It
 * has no calling thread, so tools that attribute work to "the thread that
 * called" attribute it to nobody, and it is revoked like any other client
 * session (Authorized Clients UI, `t3 auth session revoke`).
 */
export interface McpEnvironmentSessionScope extends McpInvocationScopeBase {
  readonly principal: "environment-session";
  readonly threadId: null;
  readonly sessionId: AuthSessionId;
  readonly subject: string;
}

export type McpInvocationScope = McpProviderSessionScope | McpEnvironmentSessionScope;

export class McpInvocationContext extends Context.Service<
  McpInvocationContext,
  McpInvocationScope
>()("t3/mcp/McpInvocationContext") {}

/**
 * Identity fields for the preview error when the caller is not a provider
 * session. The error's schema is provider-shaped; these placeholders make it
 * plain in logs that a bearer session tried the preview toolkit.
 */
const environmentSessionPreviewIdentity = (scope: McpEnvironmentSessionScope) => ({
  threadId: ThreadId.make("environment-session"),
  providerSessionId: `environment-session:${scope.sessionId}`,
  providerInstanceId: ProviderInstanceId.make("environment-session"),
});

export const requireMcpCapability = Effect.fn("mcp.requireCapability")(function* (
  // Exowatt: the preview error carries a "preview" literal; other capabilities
  // raise their own toolkit error (toolkits/commandCenter/handlers.ts).
  capability: Extract<McpCapability, "preview">,
) {
  const invocation = yield* McpInvocationContext;
  if (invocation.principal === "provider-session" && invocation.capabilities.has(capability)) {
    return invocation;
  }
  return yield* new PreviewAutomationUnavailableError({
    capability,
    environmentId: invocation.environmentId,
    ...(invocation.principal === "provider-session"
      ? {
          threadId: invocation.threadId,
          providerSessionId: invocation.providerSessionId,
          providerInstanceId: invocation.providerInstanceId,
        }
      : environmentSessionPreviewIdentity(invocation)),
  });
});
