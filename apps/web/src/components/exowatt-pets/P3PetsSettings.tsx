import { useEffect, useState } from "react";
import { PetsSettingsPanel } from "./vendor/react/PetsSettingsPanel";
import type { PetStore } from "./vendor/react/petStore";
import { loadP3Pets } from "./petRuntime";
import { Button } from "../ui/button";
import { SettingsPageContainer, SettingsSearchTarget } from "../settings/settingsLayout";
import "./vendor/react/pets.css";

export function P3PetsSettings() {
  const [store, setStore] = useState<PetStore | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setError(null);
    void loadP3Pets().then(
      (loaded) => {
        if (!cancelled) setStore(loaded);
      },
      (reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "Could not load pets.");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);
  return (
    <SettingsPageContainer>
      <SettingsSearchTarget id="pets">
        {store ? (
          <PetsSettingsPanel store={store} />
        ) : error ? (
          <div role="alert">
            <p>{error}</p>
            <Button onClick={() => setAttempt((value) => value + 1)}>Retry</Button>
          </div>
        ) : (
          <p role="status">Loading pets…</p>
        )}
      </SettingsSearchTarget>
    </SettingsPageContainer>
  );
}
