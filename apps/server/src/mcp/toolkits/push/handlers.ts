// Exowatt distro: handlers for the push toolkit. Each is one `ExowattPush` call.
import {
  EXOWATT_THREADS_MCP_CAPABILITY,
  ExowattPushToolError,
  type NotifyInput,
  type SetPushLevelInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ExowattPush from "../../../exowattPush/ExowattPush.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { PushToolkit } from "./tools.ts";

type ToolName = ExowattPushToolError["tool"];

const toolError = (tool: ToolName) => (cause: { readonly message: string }) =>
  new ExowattPushToolError({ tool, detail: cause.message });

const notify = Effect.fn("PushToolkit.notify")(function* (input: NotifyInput) {
  const invocation = yield* McpInvocationContext.McpInvocationContext;
  const push = yield* ExowattPush.ExowattPush;
  return yield* push
    .notify({
      title: input.title,
      body: input.body,
      level: input.level as 1 | 2 | 3 | 4 | 5 | undefined,
      threadId: input.threadId ?? McpInvocationContext.callerThreadId(invocation),
    })
    .pipe(Effect.mapError(toolError("notify")));
});

const setPushLevel = Effect.fn("PushToolkit.set_push_level")(function* (input: SetPushLevelInput) {
  const push = yield* ExowattPush.ExowattPush;
  return yield* push.levels(input).pipe(Effect.mapError(toolError("set_push_level")));
});

// exowatt: declared through McpToolAccess so `/mcp` registers them with an access rule.
const refuse = (tool: ToolName) => () =>
  new ExowattPushToolError({
    tool,
    detail: `MCP credential does not grant the ${EXOWATT_THREADS_MCP_CAPABILITY} capability`,
  });

export const PushToolkitHandlersLive = McpToolAccess.toLayer(PushToolkit, {
  notify: McpToolAccess.usesCommandCenter(refuse("notify"), notify),
  set_push_level: McpToolAccess.usesCommandCenter(refuse("set_push_level"), setPushLevel),
} satisfies McpToolAccess.Handlers<typeof PushToolkit.tools>);
