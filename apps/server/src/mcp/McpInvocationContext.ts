import {
  type AuthSessionId,
  type EnvironmentId,
  McpCapabilityUnavailableError,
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
export type McpCapability = "preview" | "device" | "pull-requests" | "command-center";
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

/** The error a missing capability surfaces as; preview keeps its own so the broker can route it. */
export type McpCapabilityError<C extends McpCapability> = C extends "preview"
  ? PreviewAutomationUnavailableError
  : McpCapabilityUnavailableError;

/**
 * Identity fields for the capability errors when the caller is not a provider
 * session. The error schemas are provider-shaped; these placeholders make it
 * plain in logs that a bearer session tried a toolkit it may not use.
 */
const environmentSessionPreviewIdentity = (scope: McpEnvironmentSessionScope) => ({
  threadId: ThreadId.make("environment-session"),
  providerSessionId: `environment-session:${scope.sessionId}`,
  providerInstanceId: ProviderInstanceId.make("environment-session"),
});

const missingCapability = (
  invocation: McpInvocationScope,
  capability: McpCapability,
): PreviewAutomationUnavailableError | McpCapabilityUnavailableError => {
  const fields = {
    environmentId: invocation.environmentId,
    ...(invocation.principal === "provider-session"
      ? {
          threadId: invocation.threadId,
          providerSessionId: invocation.providerSessionId,
          providerInstanceId: invocation.providerInstanceId,
        }
      : environmentSessionPreviewIdentity(invocation)),
  };
  return capability === "preview"
    ? new PreviewAutomationUnavailableError({ capability, ...fields })
    : new McpCapabilityUnavailableError({ capability, ...fields });
};

export const requireMcpCapability = <const C extends McpCapability>(
  capability: C,
): Effect.Effect<McpInvocationScope, McpCapabilityError<C>, McpInvocationContext> =>
  Effect.flatMap(McpInvocationContext, (invocation) =>
    // Exowatt: the preview broker routes by calling thread, so preview needs a
    // provider session; every other capability is just the grant.
    invocation.capabilities.has(capability) &&
    (capability !== "preview" || invocation.principal === "provider-session")
      ? Effect.succeed(invocation)
      : // The conditional type narrows what the literal argument decided at runtime.
        Effect.fail(missingCapability(invocation, capability) as McpCapabilityError<C>),
  ).pipe(Effect.withSpan("mcp.requireCapability"));
