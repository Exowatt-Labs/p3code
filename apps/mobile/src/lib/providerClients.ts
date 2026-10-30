import { isProviderDriverKind, PhiSettings, ProviderDriverKind } from "@t3tools/contracts";
import { acpRegistryClient } from "@t3tools/provider-acp-registry/client";
import { makeProviderClientRegistry } from "@t3tools/provider-core/client";
import { cursorClient } from "@t3tools/provider-cursor/client";
import { grokClient } from "@t3tools/provider-grok/client";
import { museClient } from "@t3tools/provider-muse/client";
import { openCodeClient } from "@t3tools/provider-opencode/client";
import { phiIcon, piClient } from "@t3tools/provider-pi/client";

const providerClients = makeProviderClientRegistry([
  // exowatt: Phi has no client package of its own; it draws its φ icon from provider-pi.
  {
    driverKind: ProviderDriverKind.make("phi"),
    label: "Phi",
    settingsSchema: PhiSettings,
    icon: phiIcon,
  },
  cursorClient,
  grokClient,
  museClient,
  openCodeClient,
  piClient,
  acpRegistryClient,
]);

export function getProviderClient(driver: string | null | undefined) {
  return isProviderDriverKind(driver) ? providerClients.get(driver) : undefined;
}
