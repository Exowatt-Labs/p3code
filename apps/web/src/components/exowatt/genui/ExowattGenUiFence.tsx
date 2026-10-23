import { type EnvironmentId, parseGenUiSpec } from "@t3tools/contracts";
import type { ReactNode } from "react";

import { useClientSettings } from "../../../hooks/useSettings";
import { GenUiView } from "./GenUiView";

/**
 * Exowatt: a ```p3-ui fence in a chat message. With the Orchestrator tab on
 * and a complete, valid spec it renders the UI; otherwise (flag off, still
 * streaming, bad JSON or a spec outside the catalog) it stays the plain code
 * block, so turning the flag off changes nothing.
 */
export function ExowattGenUiFence({
  code,
  isStreaming,
  environmentId,
  children,
}: {
  readonly code: string;
  readonly isStreaming: boolean;
  readonly environmentId: EnvironmentId | null;
  readonly children: ReactNode;
}) {
  const enabled = useClientSettings((settings) => settings["exowatt.orchestratorTab"]);
  if (!enabled) return children;
  if (isStreaming) {
    return <div className="my-2 text-xs text-muted-foreground">Building view…</div>;
  }
  const parsed = parseSpecText(code);
  if ("error" in parsed) return children;
  return (
    <div className="my-2" data-exowatt-gen-ui="">
      <GenUiView spec={parsed.spec} environmentId={environmentId} />
    </div>
  );
}

function parseSpecText(code: string) {
  try {
    return parseGenUiSpec(JSON.parse(code));
  } catch {
    return { error: "not JSON" } as const;
  }
}
