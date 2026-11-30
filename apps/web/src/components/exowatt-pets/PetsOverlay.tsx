import { useEffect, useSyncExternalStore } from "react";
import { P3PetBubble } from "./P3PetBubble";
import { getP3PetLane, resolveP3PetPark, subscribeP3PetLane } from "./petPlacement";
import { getP3PetStore, loadP3Pets, p3DefaultPetId, subscribeP3Pets } from "./petRuntime";
import { latestP3PetNeedsYou } from "./petSignals";
import { PetHost, type PetAnchor } from "./vendor/react/PetHost";
import type { PetSizeMetrics } from "./vendor/react/petSize";
import "./vendor/react/pets.css";

function subscribeToRootTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme-id"],
  });
  return () => observer.disconnect();
}
const rootThemeId = () => document.documentElement.dataset.themeId;

export default function PetsOverlay() {
  const store = useSyncExternalStore(subscribeP3Pets, getP3PetStore, getP3PetStore);
  const themeId = useSyncExternalStore(subscribeToRootTheme, rootThemeId, rootThemeId);
  const lane = useSyncExternalStore(subscribeP3PetLane, getP3PetLane, getP3PetLane);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the pets IndexedDB store once while mounted.
  useEffect(() => {
    void loadP3Pets().catch(() => {
      /* Settings exposes failures and offers retry. */
    });
  }, []);
  // Off the chat (no lane reported) the pet keeps its bottom-right default.
  const park = (metrics: PetSizeMetrics) => (lane ? resolveP3PetPark(lane, metrics) : undefined);
  return store ? (
    <PetHost
      defaultPetId={p3DefaultPetId(themeId)}
      onActivate={openNeedsYou}
      park={park}
      renderAccessory={renderBubble}
      store={store}
    />
  ) : null;
}

const openNeedsYou = () => latestP3PetNeedsYou()?.open();
const renderBubble = (anchor: PetAnchor) => <P3PetBubble anchor={anchor} />;
