import {
  siDeepseek,
  siGooglegemini,
  siKimi,
  siQwen,
  siZdotai,
  type SimpleIcon,
} from "simple-icons";

import { cn } from "~/lib/utils";
import { brandFill } from "../exowatt-customize/exowattConnectorIcon.logic";
import { ClaudeAI, type Icon, OpenAI } from "../Icons";
import type { ModelVendor } from "./modelVendor";

/** A Simple Icons (CC0) mark in its brand color, or the text color when that would vanish. */
function simpleIconMark(icon: SimpleIcon): Icon {
  const fill = brandFill(icon.hex);
  const Mark: Icon = ({ className, ...props }) => (
    <svg
      {...props}
      viewBox="0 0 24 24"
      className={cn(!fill && "fill-current", className)}
      {...(fill ? { fill } : {})}
    >
      <path d={icon.path} />
    </svg>
  );
  Mark.displayName = icon.title;
  return Mark;
}

/** exowatt: each vendor's logo. Anthropic and OpenAI use the marks of the Claude and Codex providers. */
const MODEL_VENDOR_ICONS: Record<ModelVendor, Icon> = {
  anthropic: ClaudeAI,
  openai: OpenAI,
  google: simpleIconMark(siGooglegemini),
  deepseek: simpleIconMark(siDeepseek),
  moonshot: simpleIconMark(siKimi),
  qwen: simpleIconMark(siQwen),
  zai: simpleIconMark(siZdotai),
};

/** The logo of a vendor, or null to keep the provider's. */
export const modelVendorIcon = (vendor: ModelVendor | null): Icon | null =>
  vendor ? MODEL_VENDOR_ICONS[vendor] : null;
