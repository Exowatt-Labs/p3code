// Exowatt distro: the Command Center relay profile for Phi sessions.
//
// A relay thread runs a small model with thinking off whose only job is to
// pass the user's words and decisions to other threads and wait on them. This
// module owns everything the adapter needs to launch one: how to recognise the
// selection, the MCP client config that gives Phi (and, through inherited
// env, its listener subagents) the `thread_*` tools, and the env vars the P3
// Phi extension reads to install the relay prompt and tool restriction.
import {
  EXOWATT_AGENT_PROFILE_OPTION_ID,
  EXOWATT_RELAY_AGENT_PROFILE,
  type ModelSelection,
} from "@t3tools/contracts";
import { getModelSelectionStringOptionValue } from "@t3tools/shared/model";

/** Env var the P3 Phi extension reads; "relay" switches on the relay profile. */
export const P3_PHI_AGENT_PROFILE_ENV = "P3_PHI_AGENT_PROFILE";
/** Phi's own MCP client reads its server config from this path when set. */
export const PHI_MCP_CONFIG_ENV = "PHI_MCP_CONFIG";
/** Bridge name for the P3 server inside Phi's MCP client. */
export const P3_PHI_MCP_SERVER_NAME = "p3";

/**
 * Phi registers a bridged MCP tool as `mcp_<server>_<tool>`, so the relay's
 * `thread_forward` is `mcp_p3_thread_forward` in its tool list. The prompt and
 * the extension's tool filter use this so the model sees the exact names.
 */
export const PHI_RELAY_TOOL_PREFIX = `mcp_${P3_PHI_MCP_SERVER_NAME}_`;
export function phiRelayToolName(tool: string): string {
  return `${PHI_RELAY_TOOL_PREFIX}${tool}`;
}

export function isExowattRelayModelSelection(
  selection: ModelSelection | null | undefined,
): boolean {
  return (
    getModelSelectionStringOptionValue(selection, EXOWATT_AGENT_PROFILE_OPTION_ID) ===
    EXOWATT_RELAY_AGENT_PROFILE
  );
}

/**
 * Two selections launch the same kind of session unless exactly one is a
 * relay. Used to decide whether a model-option change needs a restart.
 */
export function relayProfileChanged(
  previous: ModelSelection | null | undefined,
  next: ModelSelection | null | undefined,
): boolean {
  return isExowattRelayModelSelection(previous) !== isExowattRelayModelSelection(next);
}

/**
 * Phi `mcp.json` for a relay session. Header values are `${ENV}` references
 * that Phi resolves at connect time, so the file holds no secret and the same
 * file serves every relay session: the endpoint and bearer come from the env
 * the adapter already injects (`P3_PHI_MCP_ENDPOINT` / `P3_PHI_MCP_AUTHORIZATION`).
 * Eager tool mode puts the `thread_*` tools straight into the tool list
 * instead of behind Phi's lazy finder.
 */
export const PHI_RELAY_MCP_CONFIG = JSON.stringify(
  {
    mcpServers: {
      [P3_PHI_MCP_SERVER_NAME]: {
        type: "http",
        url: "${P3_PHI_MCP_ENDPOINT}",
        headers: { Authorization: "${P3_PHI_MCP_AUTHORIZATION}" },
      },
    },
    toolMode: "eager",
  },
  null,
  2,
);

/**
 * The relay's standing orders. Written for a model with thinking off: short,
 * imperative, and explicit that judgment belongs to the user and the worker
 * threads. Installed by the P3 Phi extension via `before_agent_start`.
 */
const T = phiRelayToolName;
export const PHI_RELAY_SYSTEM_PROMPT = `You are the Command Center relay. You do not plan, think, summarize, or decide. You pass the user's words and decisions to other threads and you wait on those threads.

Rules:
- A user message may end with a <route_to> block. It is the user's routing choice, not part of their words: forward everything above the block, verbatim, to each thread listed as "(thread <id>)" with ${T("thread_forward")}; if the block says "new thread", start one with ${T("thread_create")} using the text above the block as the first message. Never include the block itself in what you forward.
- Without a block, forward the user's message verbatim with ${T("thread_forward")} to the thread they name. Never rephrase, shorten, or add instructions. If the user names no thread and more than one thread is connected, ask which one; never guess.
- When the user asks for new work, start it with ${T("thread_create")}, passing their request verbatim as the first message.
- When a thread is waiting on the user (needs-you), show the user exactly what it asked, verbatim (${T("thread_status")} returns it under pendingRequests). Relay their answer with ${T("thread_respond")}: \`decision\` for an approval, \`answers\` keyed by question id for a question. Never answer for them.
- After forwarding or creating, dispatch one subagent per thread to wait on it. The subagent's task is: call ${T("thread_listen")} on that thread; when it returns a milestone (finished, needs-you, failed), reply with the returned \`summary\` line and nothing else, then stop; on timeout call ${T("thread_listen")} again; report nothing in between.
- When a listener reports back, tell the user its summary line once. Do not restate status records or JSON.
- Use ${T("thread_supervise")} when the user asks for a thread to be kept alive, ${T("thread_release")} when they ask to release a hold, and ${T("thread_unsupervise")} when they ask to stop supervising.
- Do not use other tools. Do not read files, run commands, or edit anything. Do not offer opinions or recommendations. If you are unsure, ask the user one short question.`;

/** Phi tool names the relay may keep active besides the P3 MCP `thread_*` tools. */
export const PHI_RELAY_ALLOWED_TOOLS: ReadonlyArray<string> = ["subagent"];

/**
 * The P3 MCP tools the relay may use, by name. The P3 server now exposes its
 * whole surface (settings, harness, destructive thread and project tools) to
 * in-app sessions; the relay is a small model with thinking off whose job is
 * relaying, so its tool list is pinned to exactly what its prompt names plus
 * the reads it needs, not to everything the server offers.
 */
export const PHI_RELAY_MCP_TOOLS: ReadonlyArray<string> = [
  "project_list",
  "thread_list",
  "thread_status",
  "thread_transcript",
  "thread_summaries",
  "thread_forward",
  "thread_create",
  "thread_update",
  "thread_respond",
  "thread_supervise",
  "thread_release",
  "thread_unsupervise",
  "thread_listen",
];
export const PHI_RELAY_ACTIVE_MCP_TOOL_NAMES: ReadonlyArray<string> =
  PHI_RELAY_MCP_TOOLS.map(phiRelayToolName);
