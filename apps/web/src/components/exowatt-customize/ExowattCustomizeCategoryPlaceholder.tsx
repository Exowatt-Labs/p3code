import { BlocksIcon, PuzzleIcon, WandSparklesIcon, type LucideIcon } from "lucide-react";

import { SettingsPageContainer, SettingsSection } from "../settings/settingsLayout";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";

const HARNESSES = ["Phi", "Codex", "Claude Code", "Cursor Agent", "Grok", "OpenCode"] as const;

const CATEGORY_COPY = {
  Skills: {
    icon: WandSparklesIcon,
    description: "Reusable instructions each harness discovers from its native skill locations.",
  },
  Plugins: {
    icon: BlocksIcon,
    description: "Installed harness packages and plugin bundles.",
  },
  Extensions: {
    icon: PuzzleIcon,
    description: "Native extension directories and package-backed extensions.",
  },
} as const satisfies Record<string, { readonly icon: LucideIcon; readonly description: string }>;

export function ExowattCustomizeCategoryPlaceholder({
  category,
}: {
  readonly category: keyof typeof CATEGORY_COPY;
}) {
  const copy = CATEGORY_COPY[category];
  const Icon = copy.icon;
  return (
    <SettingsPageContainer className="gap-10" width="wide">
      <section className="px-3 sm:px-4">
        <h2 className="text-xl font-semibold tracking-tight">{category}</h2>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{copy.description}</p>
      </section>
      {HARNESSES.map((harness) => (
        <SettingsSection key={harness} title={harness} icon={<Icon className="size-4.5" />}>
          <div className="mx-3 rounded-xl border border-dashed sm:mx-4">
            <Empty className="min-h-36 gap-3 p-6">
              <EmptyMedia variant="icon">
                <Icon />
              </EmptyMedia>
              <EmptyHeader>
                <EmptyTitle className="text-base">{category} discovery is next</EmptyTitle>
                <EmptyDescription>
                  This harness section is reserved for the follow-up configuration inventory.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        </SettingsSection>
      ))}
    </SettingsPageContainer>
  );
}
