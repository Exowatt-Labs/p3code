import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { searchableSetting } from "../settings/settingsSearch";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { P3_BUNDLED_PETS, loadP3Pets, p3DefaultPetId } from "./petRuntime";
import {
  PetStoreError,
  type InstalledPetSummary,
  type PetPreferences,
  type PetStore,
} from "./vendor/react/petStore";

const SIZES = [
  { label: "Small", value: 0.5 },
  { label: "Medium", value: 0.625 },
  { label: "Large", value: 0.75 },
] as const;
const BUNDLED: ReadonlySet<string> = new Set(Object.values(P3_BUNDLED_PETS));

function subscribeToRootTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme-id"],
  });
  return () => observer.disconnect();
}
const rootThemeId = () => document.documentElement.dataset.themeId;

export function P3PetsSettings() {
  const [attempt, setAttempt] = useState(0);
  // A retry remounts the loader, which starts it again from a clean state.
  return <P3PetsSettingsLoader key={attempt} onRetry={() => setAttempt((value) => value + 1)} />;
}

function P3PetsSettingsLoader({ onRetry }: { onRetry: () => void }) {
  const [store, setStore] = useState<PetStore | null>(null);
  const [error, setError] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the pets IndexedDB store with cancellation on unmount.
  useEffect(() => {
    let cancelled = false;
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
  }, []);
  return (
    <SettingsPageContainer>
      {store ? (
        <PetsSettingsSections store={store} />
      ) : error ? (
        <div role="alert" className="flex items-center gap-3 px-3 text-sm sm:px-4">
          <p>{error}</p>
          <Button size="sm" variant="outline" onClick={onRetry}>
            Retry
          </Button>
        </div>
      ) : (
        <p role="status" className="px-3 text-sm text-muted-foreground sm:px-4">
          Loading pets…
        </p>
      )}
    </SettingsPageContainer>
  );
}

interface PetsData {
  readonly pets: readonly InstalledPetSummary[];
  readonly preferences: PetPreferences;
}

function usePetsData(store: PetStore) {
  const [data, setData] = useState<PetsData | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the pets IndexedDB store, which notifies on every write.
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      void Promise.all([store.list(), store.readPreferences()]).then(([pets, preferences]) => {
        if (!cancelled) setData({ pets, preferences });
      });
    load();
    const unsubscribe = store.subscribe(load);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [store]);
  return data;
}

function PetsSettingsSections({ store }: { readonly store: PetStore }) {
  const data = usePetsData(store);
  const themeId = useSyncExternalStore(subscribeToRootTheme, rootThemeId, rootThemeId);
  const [status, setStatus] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  if (!data) return null;
  const { pets, preferences } = data;
  const save = (next: Partial<PetPreferences>) =>
    void store.writePreferences({ ...preferences, ...next }).catch((error: unknown) => {
      setStatus(describe(error));
    });
  const themePetId = p3DefaultPetId(themeId);
  const shownId =
    preferences.selectedPetId !== null && pets.some((pet) => pet.id === preferences.selectedPetId)
      ? preferences.selectedPetId
      : themePetId;
  const install = async (file: File) => {
    setStatus("Installing…");
    try {
      const installed = await store.install(new Uint8Array(await file.arrayBuffer()));
      await store.writePreferences({ ...preferences, selectedPetId: installed.id });
      setStatus(`${installed.displayName} installed.`);
    } catch (error) {
      setStatus(describe(error));
    }
  };

  return (
    <>
      <SettingsSection id="pets" title="Pet">
        <SettingsRow
          {...searchableSetting("pets-enabled")}
          description="A small companion beside the chat. It waves when a thread needs you; click it to open that thread. Saved on this device."
          control={
            <Switch
              aria-label="Show a pet"
              checked={preferences.enabled}
              onCheckedChange={(checked) => save({ enabled: Boolean(checked) })}
            />
          }
        />
        <SettingsRow
          {...searchableSetting("pets-size")}
          description="Size on screen."
          control={
            <ToggleGroup
              aria-label="Pet size"
              value={
                SIZES.some((size) => size.value === preferences.petSize)
                  ? [String(preferences.petSize)]
                  : []
              }
              onValueChange={(next) => {
                const size = SIZES.find((option) => String(option.value) === next[0]);
                if (size) save({ petSize: size.value });
              }}
            >
              {SIZES.map((size) => (
                <Toggle key={size.value} value={String(size.value)}>
                  {size.label}
                </Toggle>
              ))}
            </ToggleGroup>
          }
        />
        <SettingsRow
          {...searchableSetting("pets-cursor")}
          description="Now and then it turns to look at your pointer."
          control={
            <Switch
              aria-label="Watch the pointer"
              checked={preferences.cursorCuriosity}
              onCheckedChange={(checked) => save({ cursorCuriosity: Boolean(checked) })}
            />
          }
        />
        <SettingsRow
          {...searchableSetting("pets-position")}
          description={
            preferences.position === null
              ? "Sits in the empty space beside the chat, and hides when there is none. Drag it to put it anywhere."
              : "You moved it, so it stays where you put it."
          }
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={preferences.position === null}
              onClick={() => save({ position: null })}
            >
              Put back
            </Button>
          }
        />
      </SettingsSection>
      <SettingsSection id="pets-choose" title="Choose a pet">
        {pets.map((pet) => (
          <SettingsRow
            key={pet.id}
            title={
              <span className="flex items-center gap-3">
                <PetThumbnail pet={pet} store={store} />
                {pet.displayName}
              </span>
            }
            description={pet.description}
            status={
              preferences.selectedPetId === null && pet.id === themePetId
                ? "Matches your theme."
                : undefined
            }
            control={
              <div className="flex items-center gap-2">
                {BUNDLED.has(pet.id) ? null : (
                  <Button
                    size="sm"
                    variant="ghost-muted"
                    aria-label={`Remove ${pet.displayName}`}
                    onClick={() =>
                      void store
                        .remove(pet.id)
                        .catch((error: unknown) => setStatus(describe(error)))
                    }
                  >
                    Remove
                  </Button>
                )}
                <Button
                  size="sm"
                  variant={pet.id === shownId ? "secondary" : "outline"}
                  aria-pressed={pet.id === shownId}
                  disabled={pet.id === shownId}
                  onClick={() => save({ selectedPetId: pet.id })}
                >
                  {pet.id === shownId ? "Shown" : "Show"}
                </Button>
              </div>
            }
          />
        ))}
        <SettingsRow
          {...searchableSetting("pets-match-theme")}
          description="Koi with the Koi theme, Romeo with every other."
          control={
            <Switch
              aria-label="Match the theme"
              checked={preferences.selectedPetId === null}
              onCheckedChange={(checked) => save({ selectedPetId: checked ? null : shownId })}
            />
          }
        />
        <SettingsRow
          {...searchableSetting("pets-install")}
          description="A .t3pet package holds a manifest and images only."
          status={status ?? undefined}
          control={
            <>
              <input
                ref={fileInput}
                type="file"
                accept=".t3pet,application/zip"
                aria-label="Install a pet package"
                className="sr-only"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void install(file);
                }}
              />
              <Button size="sm" variant="outline" onClick={() => fileInput.current?.click()}>
                Choose file…
              </Button>
            </>
          }
        />
      </SettingsSection>
    </>
  );
}

function PetThumbnail({
  pet,
  store,
}: {
  readonly pet: InstalledPetSummary;
  readonly store: PetStore;
}): ReactNode {
  const [url, setUrl] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- turns the stored thumbnail bytes into an object URL and revokes it.
  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    void store.readAsset(pet.id, pet.thumbnailPath).then((bytes) => {
      if (!bytes || cancelled) return;
      objectUrl = URL.createObjectURL(
        new Blob([bytes.slice().buffer as ArrayBuffer], { type: "image/webp" }),
      );
      setUrl(objectUrl);
    });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [pet.id, pet.thumbnailPath, store]);
  return (
    <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted">
      {url ? (
        <img
          alt=""
          className="size-10 object-contain"
          src={url}
          style={{ imageRendering: "pixelated" }}
        />
      ) : null}
    </span>
  );
}

function describe(error: unknown): string {
  if (error instanceof PetStoreError && error.issues.length > 0) {
    return error.issues.map((issue) => issue.message).join("; ");
  }
  return error instanceof Error ? error.message : "That did not work.";
}
