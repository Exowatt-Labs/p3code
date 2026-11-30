// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vite-plus/test";
import { validatePetArchive } from "./vendor/core/archive";
import { P3_BUNDLED_PETS } from "./petRuntime";
import { createIndexedDbPetStore, ensureBundledPet } from "./vendor/react/indexedDbPetStore";

const archive = (name: "romeo" | "koi") =>
  NodeFSP.readFile(new URL(`./${name}.t3pet`, import.meta.url));

describe("P3 bundled pets", () => {
  it.each([
    ["romeo", P3_BUNDLED_PETS.romeo],
    ["koi", P3_BUNDLED_PETS.koi],
  ] as const)("ships a valid %s archive with both directional atlases", async (name, id) => {
    const result = await validatePetArchive(await archive(name));
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    expect(result.value.manifest.id).toBe(id);
    expect(result.value.files.size).toBe(4);
  });

  it("preserves disabled state, position, and size across app restarts and repeated bundle initialization", async () => {
    const database = new IDBFactory();
    const first = createIndexedDbPetStore(database);
    const bytes = [await archive("romeo"), await archive("koi")];
    for (const pet of bytes) await ensureBundledPet(first, pet);
    const preferences = {
      ...(await first.readPreferences()),
      enabled: false,
      petSize: 0.75,
      position: { x: 90, y: 100 },
    };
    await first.writePreferences(preferences);
    const reopened = createIndexedDbPetStore(database);
    for (const pet of bytes) await ensureBundledPet(reopened, pet);
    expect(await reopened.readPreferences()).toEqual(preferences);
    expect(await reopened.list()).toHaveLength(2);
  });

  it("installs both bundled pets on a fresh device without choosing one, so the theme picks", async () => {
    const fresh = createIndexedDbPetStore(new IDBFactory());
    for (const name of ["romeo", "koi"] as const)
      await ensureBundledPet(fresh, await archive(name));
    expect(await fresh.readPreferences()).toMatchObject({ enabled: true, selectedPetId: null });
  });
});
