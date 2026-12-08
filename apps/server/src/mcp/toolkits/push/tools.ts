// Exowatt distro: the push toolkit. Agents push the user's phone on the attention scale and apply
// the user's "quieter/louder/mute X". Tool names are a wire contract; keep them stable.
import {
  ExowattPushToolError,
  NotifyInput,
  NotifyResult,
  SetPushLevelInput,
  SetPushLevelResult,
} from "@t3tools/contracts";
import { Tool, Toolkit } from "effect/ai";

import * as ExowattPush from "../../../exowattPush/ExowattPush.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [McpInvocationContext.McpInvocationContext, ExowattPush.ExowattPush];

const NotifyTool = Tool.make("notify", {
  description:
    "Push the user's phone. Use only when they would want to know now: a result worth seeing (level 3) or something only they can do (level 4). Routine progress is level 1, so do not call this for it. The server applies their levels, daily caps, quiet hours and presence, and may hold or drop the push; the result says what happened and why.",
  parameters: NotifyInput,
  success: NotifyResult,
  failure: ExowattPushToolError,
  dependencies,
})
  .annotate(Tool.Title, "Push notification")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false);

const SetPushLevelTool = Tool.make("set_push_level", {
  description:
    "Apply the user's own 'quieter/louder/mute/reset X' to their phone pushes, for one push type, project or thread. Never raise a level they did not ask for. No arguments lists every type's level, their overrides, the daily caps and quiet hours.",
  parameters: SetPushLevelInput,
  success: SetPushLevelResult,
  failure: ExowattPushToolError,
  dependencies,
})
  .annotate(Tool.Title, "Set push level")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false);

export const PushToolkit = Toolkit.make(NotifyTool, SetPushLevelTool);
