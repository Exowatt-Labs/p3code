import type { ProviderAdapterError } from "../Errors.ts";
import type { ProviderAdapterShape } from "./ProviderAdapter.ts";

/** Temporary stable-architecture boundary for native Phi RPC sessions. */
export interface PhiAdapterShape extends ProviderAdapterShape<ProviderAdapterError> {}
