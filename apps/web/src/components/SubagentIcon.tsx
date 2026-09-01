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
  GitPullRequest,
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
  "git-pull-request": GitPullRequest,
  "git-branch": GitBranch,
  terminal: Terminal,
  settings: Settings,
  wrench: Wrench,
  gauge: Gauge,
  "chart-no-axes-combined": ChartNoAxesCombined,
  "lock-keyhole": LockKeyhole,
  network: Network,
  cpu: Cpu,
  bot: Bot,
} satisfies Record<SubagentIconName, LucideIcon>;

export function SubagentIcon({
  name,
  className,
}: {
  name: SubagentIconName | null;
  className?: string;
}) {
  const Icon = name ? SUBAGENT_ICONS[name] : Bot;
  return <Icon aria-hidden className={className} />;
}
