// Exowatt: inline in Voice settings' destination row when audio goes to another
// environment but this Mac can transcribe on-device with Phonon-2.
import type { EnvironmentId } from "@t3tools/contracts";
import { CpuIcon } from "lucide-react";

import { useExowattLocalPhononSuggestion } from "../../speech/exowattLocalVoice";
import { Button } from "../ui/button";

export function ExowattPhononDestinationHint(props: {
  readonly destinationEnvironmentId: EnvironmentId | null;
}) {
  const suggestion = useExowattLocalPhononSuggestion(props.destinationEnvironmentId);
  if (!suggestion) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
      <span className="flex min-w-0 items-center gap-1.5">
        <CpuIcon aria-hidden className="size-3.5 shrink-0" />
        This Mac can transcribe on-device with Phonon-2.
      </span>
      <Button size="compact" variant="outline" onClick={suggestion.useThisMac}>
        Use this Mac
      </Button>
    </div>
  );
}
