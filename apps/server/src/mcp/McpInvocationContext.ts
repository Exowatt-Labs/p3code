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

// Exowatt: "command-center" is granted to provider sessions when thread tools
// are enabled and to environment-auth bearer sessions that hold
// `orchestration:operate` (McpHttpServer).
export type McpCapability = "preview" | "device" | "pull-requests" | "command-center";

interface McpInvocationScopeBase {
  readonly environmentId: EnvironmentId;
  readonly capabilities: ReadonlySet<McpCapability>;
  readonly issuedAt: number;
}

/** A credential the server issued to one provider session, bound to the thread it runs. */
export interface McpProviderSessionScope extends McpInvocationScopeBase {
  // Optional so upstream's provider-shaped scopes (no principal) keep working:
  // anything that is not an environment session is a provider session.
  readonly principal?: "provider-session";
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  readonly providerInstanceId: ProviderInstanceId;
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
    ...(invocation.principal !== "environment-session"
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

/**
 * Exowatt: capabilities that act on the calling thread (the preview broker
 * routes by it, device sessions and pull-request links hang off it). Only a
 * provider session has one, so these narrow the scope; "command-center" is a
 * plain grant that environment-auth bearer sessions hold too.
 */
export type McpThreadBoundCapability = Exclude<McpCapability, "command-center">;

export type McpCapabilityScope<C extends McpCapability> = C extends McpThreadBoundCapability
  ? McpProviderSessionScope
  : McpInvocationScope;

export const requireMcpCapability = <const C extends McpCapability>(
  capability: C,
): Effect.Effect<McpCapabilityScope<C>, McpCapabilityError<C>, McpInvocationContext> =>
  McpInvocationContext.pipe(
    Effect.filterOrFail(
      (invocation) =>
        invocation.capabilities.has(capability) &&
        (capability === "command-center" || invocation.principal !== "environment-session"),
      // The conditional type narrows what the literal argument decided at runtime.
      (invocation) => missingCapability(invocation, capability) as McpCapabilityError<C>,
    ),
    // Exowatt: thread-bound capabilities only pass for provider sessions (checked above).
    Effect.map((invocation) => invocation as McpCapabilityScope<C>),
    Effect.withSpan("mcp.requireCapability"),
  );
