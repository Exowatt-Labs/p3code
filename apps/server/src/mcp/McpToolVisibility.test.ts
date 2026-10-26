import {
  AuthOrchestrationOperateScope,
  AuthSessionId,
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import { HttpServerResponse } from "effect/http";

import type { McpInvocationScope } from "./McpInvocationContext.ts";
import * as McpToolVisibility from "./McpToolVisibility.ts";

const environmentId = EnvironmentId.make("environment-visibility-test");

const providerScope = (
  capabilities: McpInvocationScope["capabilities"] = new Set(["preview", "orchestration"]),
): McpInvocationScope => ({
  environmentId,
  requestNamespace: "provider-session-1",
  thread: {
    threadId: ThreadId.make("thread-1"),
    providerSessionId: "provider-session-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities,
  issuedAt: 0,
});

const session = (scopes: ReadonlyArray<string>) =>
  ({
    sessionId: AuthSessionId.make("session-agent"),
    subject: "claude-code",
    scopes,
  }) as never;

const toolsList = (names: ReadonlyArray<string>) =>
  JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    result: { tools: names.map((name) => ({ name, inputSchema: {} })) },
  });

const listedNames = (text: string | null) =>
  text === null
    ? null
    : (JSON.parse(text) as { result: { tools: Array<{ name: string }> } }).result.tools.map(
        (tool) => tool.name,
      );

describe("environment-session MCP principal", () => {
  it("needs the operate scope and then holds only command-center", () => {
    assert.strictEqual(
      McpToolVisibility.environmentSessionMcpScope({
        environmentId,
        session: session(["orchestration:read"]),
        issuedAt: 1,
      }),
      "insufficient_scope",
    );
    const scope = McpToolVisibility.environmentSessionMcpScope({
      environmentId,
      session: session([AuthOrchestrationOperateScope]),
      issuedAt: 1,
    });
    assert.notStrictEqual(scope, "insufficient_scope");
    if (scope === "insufficient_scope") return;
    assert.deepStrictEqual([...scope.capabilities], ["command-center"]);
    assert.deepStrictEqual(scope.environmentSession, {
      sessionId: AuthSessionId.make("session-agent"),
      subject: "claude-code",
    });
  });

  it("gives provider sessions command-center only while an agent-tool setting is on", () => {
    assert.isFalse(
      McpToolVisibility.providerSessionsGetCommandCenter({
        enableAgentThreadTools: false,
        enableAgentP3Tools: false,
      }),
    );
    assert.isTrue(
      McpToolVisibility.providerSessionsGetCommandCenter({
        enableAgentThreadTools: false,
        enableAgentP3Tools: true,
      }),
    );
    const widened = McpToolVisibility.withCommandCenter(providerScope());
    assert.deepStrictEqual([...widened.capabilities].toSorted(), [
      "command-center",
      "orchestration",
      "preview",
    ]);
  });
});

describe("tools/list visibility", () => {
  const upstream = ["t3_thread_list", "preview_snapshot", "device_list"];
  const p3 = ["thread_list", "thread_focus", "settings_get"];
  const listing = toolsList([...upstream, ...p3]);

  it("shows an environment session only the P3 toolkits", () => {
    const scope = McpToolVisibility.makeEnvironmentSessionScope({
      environmentId,
      sessionId: AuthSessionId.make("session-agent"),
      subject: "claude-code",
      issuedAt: 0,
    });
    assert.deepStrictEqual(
      listedNames(McpToolVisibility.filterMcpToolsListJson(scope, listing)),
      p3,
    );
  });

  it("shows a provider session the P3 toolkits only with command-center", () => {
    assert.deepStrictEqual(
      listedNames(McpToolVisibility.filterMcpToolsListJson(providerScope(), listing)),
      upstream,
    );
    const widened = McpToolVisibility.withCommandCenter(providerScope());
    assert.strictEqual(McpToolVisibility.filterMcpToolsListJson(widened, listing), null);
  });

  it("leaves other responses untouched", () => {
    const scope = providerScope();
    assert.strictEqual(
      McpToolVisibility.filterMcpToolsListJson(scope, '{"jsonrpc":"2.0","id":1,"result":{}}'),
      null,
    );
    const response = HttpServerResponse.text("event: message", {
      contentType: "text/event-stream",
    });
    assert.strictEqual(McpToolVisibility.filterMcpToolsListResponse(scope, response), response);
    const filtered = McpToolVisibility.filterMcpToolsListResponse(
      scope,
      HttpServerResponse.text(listing, { contentType: "application/json" }),
    );
    assert.strictEqual(filtered.body._tag, "Uint8Array");
    if (filtered.body._tag !== "Uint8Array") return;
    assert.deepStrictEqual(listedNames(new TextDecoder().decode(filtered.body.body)), upstream);
  });
});
