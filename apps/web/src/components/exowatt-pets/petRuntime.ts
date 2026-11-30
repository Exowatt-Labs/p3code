import { createIndexedDbPetStore, ensureBundledPet } from "./vendor/react/indexedDbPetStore";
import type { PetStore } from "./vendor/react/petStore";

/** Pets that ship with P3 and cannot be removed. */
export const P3_BUNDLED_PETS = {
  romeo: "romeo-golden-british-shorthair",
  koi: "koi",
} as const;

const BUNDLED_ARCHIVES = [
  new URL("./romeo.t3pet", import.meta.url),
  new URL("./koi.t3pet", import.meta.url),
];

/** The pet shown while none is chosen: the Koi theme brings its koi, every other theme Romeo. */
export const p3DefaultPetId = (themeId: string | undefined) =>
  themeId === "koi" ? P3_BUNDLED_PETS.koi : P3_BUNDLED_PETS.romeo;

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

/** One store per renderer; its database name and schema survive P3 releases. */
export function loadP3Pets(): Promise<PetStore> {
  initialization ??= (async () => {
    const petStore = (store ??= createIndexedDbPetStore());
    for (const url of BUNDLED_ARCHIVES) {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Could not load a bundled pet (${response.status}).`);
      await ensureBundledPet(petStore, new Uint8Array(await response.arrayBuffer()));
    }
    readyStore = petStore;
    for (const listener of listeners) listener();
    return petStore;
  })().catch((error: unknown) => {
    initialization = undefined;
    throw error;
  });
  return initialization;
}
