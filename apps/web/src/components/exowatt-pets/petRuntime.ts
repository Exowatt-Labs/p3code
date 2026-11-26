import { createIndexedDbPetStore, ensureBundledPet } from "./vendor/react/indexedDbPetStore";
import type { PetStore } from "./vendor/react/petStore";

let store: PetStore | undefined;
let readyStore: PetStore | null = null;
const listeners = new Set<() => void>();
export const getP3PetStore = () => readyStore;
export const subscribeP3Pets = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
let initialization: Promise<PetStore> | undefined;

/** Enabled with nothing selected shows no pet, so the bundled one fills that gap; a chosen pet or the off switch stays. */
export async function selectBundledPetByDefault(petStore: PetStore, bundledId: string) {
  const preferences = await petStore.readPreferences();
  if (preferences.selectedPetId === null) {
    await petStore.writePreferences({ ...preferences, selectedPetId: bundledId });
  }
}

/** One store per renderer; its database name and schema survive P3 releases. */
export function loadP3Pets(): Promise<PetStore> {
  initialization ??= (async () => {
    const petStore = (store ??= createIndexedDbPetStore());
    const response = await fetch(new URL("./romeo.t3pet", import.meta.url));
    if (!response.ok) throw new Error(`Could not load Romeo (${response.status}).`);
    const bundled = await ensureBundledPet(petStore, new Uint8Array(await response.arrayBuffer()));
    await selectBundledPetByDefault(petStore, bundled.id);
    // Removing the selected pet falls back to the bundled one (which cannot be removed).
    petStore.subscribe(() => void selectBundledPetByDefault(petStore, bundled.id).catch(() => {}));
    readyStore = petStore;
    for (const listener of listeners) listener();
    return petStore;
  })().catch((error: unknown) => {
    initialization = undefined;
    throw error;
  });
  return initialization;
}
