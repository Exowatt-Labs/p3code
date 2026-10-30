import {
  AntigravitySettings,
  ClaudeSettings,
  CodexSettings,
  PhiSettings,
  ProviderDriverKind,
} from "@t3tools/contracts";
import { acpRegistryClient } from "@t3tools/provider-acp-registry/client";
import { makeProviderClientRegistry } from "@t3tools/provider-core/client";
import { cursorClient } from "@t3tools/provider-cursor/client";
import { grokClient } from "@t3tools/provider-grok/client";
import { museClient } from "@t3tools/provider-muse/client";
import { openCodeClient } from "@t3tools/provider-opencode/client";
import { phiIcon, piClient } from "@t3tools/provider-pi/client";

export const providerClients = makeProviderClientRegistry([
  // exowatt: Phi, P3's default harness, listed first; it draws its own φ icon.
  {
    driverKind: ProviderDriverKind.make("phi"),
    label: "Phi",
    badgeLabel: "Stable Adapter",
    settingsSchema: PhiSettings,
    icon: phiIcon,
  },
  {
    driverKind: ProviderDriverKind.make("codex"),
    label: "Codex",
    settingsSchema: CodexSettings,
  },
  {
    driverKind: ProviderDriverKind.make("claudeAgent"),
    label: "Claude",
    settingsSchema: ClaudeSettings,
  },
  cursorClient,
  grokClient,
  openCodeClient,
  {
    driverKind: ProviderDriverKind.make("antigravity"),
    label: "Antigravity",
    settingsSchema: AntigravitySettings,
  },
  museClient,
  piClient,
  acpRegistryClient,
]);
