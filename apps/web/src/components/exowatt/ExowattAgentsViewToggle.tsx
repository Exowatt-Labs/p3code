import { Toggle as GroupToggle, ToggleGroup } from "../ui/toggle-group";
import { type ExowattAgentsView, useExowattAgentsView } from "./useExowattAgentsView";

/** Command center ⇄ Fleet. Lives in the header of both surfaces on `/agents`. */
export function ExowattAgentsViewToggle() {
  const [view, setView] = useExowattAgentsView();
  return (
    <ToggleGroup
      aria-label="Agents view"
      variant="segmented"
      value={[view]}
      onValueChange={(next) => {
        const value = next[0];
        if (value === "command" || value === "fleet") setView(value as ExowattAgentsView);
      }}
    >
      <GroupToggle value="command">Command center</GroupToggle>
      <GroupToggle value="fleet">Fleet</GroupToggle>
    </ToggleGroup>
  );
}
