import { useEffect, useSyncExternalStore } from "react";
import { PetHost } from "./vendor/react/PetHost";
import { getP3PetStore, loadP3Pets, subscribeP3Pets } from "./petRuntime";
import "./vendor/react/pets.css";

export default function PetsOverlay() {
  const store = useSyncExternalStore(subscribeP3Pets, getP3PetStore, getP3PetStore);
  useEffect(() => {
    void loadP3Pets().catch(() => {
      /* Settings exposes failures and offers retry. */
    });
  }, []);
  return store ? <PetHost store={store} /> : null;
}
