import type { ClientSettings } from "@t3tools/contracts";
import { arrayMove } from "@dnd-kit/sortable";
import { msg } from "gt-react";

// Ids are stored in client settings, so never rename one. The order follows the cards.
// exowatt: Open in editor (`openIn`) is gone and scripts start hidden.
export const THREAD_DETAILS_ITEMS = [
  { id: "environment", label: msg("Machine, project and worktree"), defaultVisible: true },
  { id: "branch", label: msg("Branch and pull request"), defaultVisible: true },
  { id: "gitActions", label: msg("Git actions"), defaultVisible: true },
  { id: "repositories", label: msg("Repositories"), defaultVisible: true },
  {
    id: "changes",
    label: msg({ context: "thread details item: version control changes" })`Changes`,
    defaultVisible: true,
  },
  { id: "scripts", label: msg("Project actions"), defaultVisible: false },
  { id: "status", label: msg("Agent and status"), defaultVisible: true },
  { id: "lineage", label: msg("Agent team and lineage"), defaultVisible: true },
  { id: "sideChats", label: msg("Side chats"), defaultVisible: true },
  { id: "servers", label: msg("Ports"), defaultVisible: true },
  { id: "outputs", label: msg("Outputs"), defaultVisible: true },
  { id: "automations", label: msg("Automations"), defaultVisible: true },
  { id: "tasks", label: msg("Agent tasks"), defaultVisible: false },
  { id: "usage", label: msg("Usage limits"), defaultVisible: false },
  { id: "context", label: msg("Context window"), defaultVisible: true },
  {
    id: "machineLoad",
    label: msg({ context: "thread details item: CPU, memory and disk use" })`Machine load`,
    defaultVisible: false,
  },
] as const;

export type ThreadDetailsItemId = (typeof THREAD_DETAILS_ITEMS)[number]["id"];
export type ThreadDetailsVisibility = Readonly<Record<ThreadDetailsItemId, boolean>>;

type ThreadDetailsItem = (typeof THREAD_DETAILS_ITEMS)[number];
type ThreadDetailsItemSettings = Pick<
  ClientSettings,
  "threadDetailsItems" | "threadDetailsUsageEnabled"
>;

// People who turned on the retired Labs toggle keep Usage until they change it here.
// exowatt: Context (with Phi's cost) is on for everyone.
function defaultVisible(item: ThreadDetailsItem, settings: ThreadDetailsItemSettings) {
  if (item.id === "usage") return settings.threadDetailsUsageEnabled;
  if (item.id === "repositories") return settings.threadDetailsItems.gitActions ?? true;
  return item.defaultVisible;
}

export function resolveThreadDetailsVisibility(
  settings: ThreadDetailsItemSettings,
): ThreadDetailsVisibility {
  return Object.fromEntries(
    THREAD_DETAILS_ITEMS.map((item) => [
      item.id,
      settings.threadDetailsItems[item.id] ?? defaultVisible(item, settings),
    ]),
  ) as Record<ThreadDetailsItemId, boolean>;
}

/** Stores only choices that differ from the default, so a later default change reaches everyone else. */
export function setThreadDetailsItem(
  settings: ThreadDetailsItemSettings,
  item: ThreadDetailsItem,
  visible: boolean,
): ClientSettings["threadDetailsItems"] {
  const { [item.id]: _previous, ...rest } = settings.threadDetailsItems;
  const next = visible === defaultVisible(item, settings) ? rest : { ...rest, [item.id]: visible };
  return item.id === "gitActions" && rest.repositories === undefined
    ? { ...next, repositories: settings.threadDetailsItems.gitActions ?? true }
    : next;
}

export function isDefaultThreadDetailsVisibility(visibility: ThreadDetailsVisibility) {
  return THREAD_DETAILS_ITEMS.every((item) => visibility[item.id] === item.defaultVisible);
}

// The card's movable blocks. A block in a group shares one section with group neighbors next to it.
// Ids are stored in client settings, so never rename one.
// exowatt: blocks follow P3's cards (`card`): neighbors with one card share one floating card.
// Open in editor is gone, the project's actions are their own section, and Status and Outputs are
// P3's blocks.
export const THREAD_DETAILS_BLOCKS = [
  {
    id: "environment",
    group: "workspace",
    card: "where",
    label: msg("Machine, project and worktree"),
  },
  { id: "branch", group: "versionControl", card: "where", label: msg("Branch and pull request") },
  { id: "git", group: "versionControl", card: "where", label: msg("Git actions") },
  { id: "repositories", group: "versionControl", card: "where", label: msg("Repositories") },
  { id: "scripts", group: null, card: "where", label: msg("Project actions") },
  { id: "status", group: null, card: "agent", label: msg("Agent and status") },
  { id: "relationships", group: null, card: "agent", label: msg("Agent team and side chats") },
  { id: "servers", group: null, card: "servers", label: msg("Ports") },
  { id: "outputs", group: null, card: "outputs", label: msg("Outputs") },
  { id: "automations", group: null, card: "automations", label: msg("Automations") },
  { id: "tasks", group: null, card: "tasks", label: msg("Agent tasks") },
  { id: "usage", group: null, card: "context", label: msg("Usage limits") },
  { id: "context", group: null, card: "context", label: msg("Context window") },
  {
    id: "machineLoad",
    group: null,
    card: "machineLoad",
    label: msg({ context: "thread details item: CPU, memory and disk use" })`Machine load`,
  },
] as const;

export type ThreadDetailsBlockId = (typeof THREAD_DETAILS_BLOCKS)[number]["id"];

const DEFAULT_BLOCK_ORDER = THREAD_DETAILS_BLOCKS.map((block) => block.id);

/** Saved order first; a block it never mentions, such as one added later, keeps its default neighbor. */
export function resolveThreadDetailsOrder(
  settings: Pick<ClientSettings, "threadDetailsOrder">,
): ReadonlyArray<ThreadDetailsBlockId> {
  const order = [
    ...new Set(
      settings.threadDetailsOrder.filter((id): id is ThreadDetailsBlockId =>
        DEFAULT_BLOCK_ORDER.includes(id as ThreadDetailsBlockId),
      ),
    ),
  ];
  DEFAULT_BLOCK_ORDER.forEach((id, index) => {
    if (order.includes(id)) return;
    const previous = DEFAULT_BLOCK_ORDER[index - 1];
    order.splice(previous === undefined ? 0 : order.indexOf(previous) + 1, 0, id);
  });
  return order;
}

/** Moves a block to where `target` is; an order equal to the default saves as `[]`. */
export function moveThreadDetailsBlock(
  order: ReadonlyArray<ThreadDetailsBlockId>,
  id: ThreadDetailsBlockId,
  target: ThreadDetailsBlockId,
): ClientSettings["threadDetailsOrder"] {
  const next = arrayMove([...order], order.indexOf(id), order.indexOf(target));
  return isDefaultThreadDetailsOrder(next) ? [] : next;
}

export function isDefaultThreadDetailsOrder(order: ReadonlyArray<ThreadDetailsBlockId>) {
  return order.join() === DEFAULT_BLOCK_ORDER.join();
}

/** Also clears the retired Labs flag, so Usage returns to off. */
export const RESET_THREAD_DETAILS_ITEMS = {
  threadDetailsItems: {},
  threadDetailsOrder: [],
  threadDetailsUsageEnabled: false,
} satisfies Partial<ClientSettings>;
