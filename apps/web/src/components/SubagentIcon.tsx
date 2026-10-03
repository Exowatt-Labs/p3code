import type { SubagentIconName } from "@t3tools/contracts";
import {
  BookOpen,
  Bot,
  Bug,
  ChartNoAxesCombined,
  Cloud,
  Code2,
  Cpu,
  Database,
  FileText,
  FlaskConical,
  Gauge,
  GitBranch,
  Globe,
  LockKeyhole,
  Network,
  Palette,
  PanelsTopLeft,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Terminal,
  Wrench,
  type LucideIcon,
} from "lucide-react";

import { PullRequestGlyph } from "./pullRequest/pullRequestIcons";

const SUBAGENT_ICONS = {
  search: Search,
  "code-2": Code2,
  "shield-check": ShieldCheck,
  bug: Bug,
  "flask-conical": FlaskConical,
  database: Database,
  server: Server,
  cloud: Cloud,
  globe: Globe,
  palette: Palette,
  "panels-top-left": PanelsTopLeft,
  "file-text": FileText,
  "book-open": BookOpen,
  "git-pull-request": PullRequestGlyph.pullRequest,
  "git-branch": GitBranch,
  terminal: Terminal,
  settings: Settings,
  wrench: Wrench,
  gauge: Gauge,
  "chart-no-axes-combined": ChartNoAxesCombined,
  "lock-keyhole": LockKeyhole,
  network: Network,
  cpu: Cpu,
} satisfies Record<SubagentIconName, LucideIcon>;

export function SubagentIcon({
  name,
  className,
  fallbackIcon = Bot,
}: {
  name: SubagentIconName | null;
  className?: string;
  /** Rendered while no allowlisted icon has been selected yet. */
  fallbackIcon?: LucideIcon;
}) {
  const Icon = name ? SUBAGENT_ICONS[name] : fallbackIcon;
  return <Icon aria-hidden className={className} />;
}
