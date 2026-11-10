// Exowatt distribution constants consumed outside packages that directly own
// the wire contracts. Keep contracts as the single source of truth.
export {
  EXOWATT_DEV_SERVER_VERSION_PREFIX,
  EXOWATT_P3_SERVER_COMPAT,
  EXOWATT_P3_SERVER_COMPAT_MANIFEST_KEY,
} from "@t3tools/contracts";

/** The Phonon-2 row of an environment's speech catalog (phonon-coreml engine, Apple silicon). */
export const PHONON_SPEECH_MODEL_ID = "FermionResearch/Phonon-2-CoreML";
