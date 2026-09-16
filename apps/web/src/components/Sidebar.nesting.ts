export const SIDEBAR_NESTING_SHELF_NAMES = [
  "pinned",
  "active",
  "snoozed",
  "settled",
  "visibleSnoozed",
  "renderedSettled",
] as const;

export type SidebarNestingShelfName = (typeof SIDEBAR_NESTING_SHELF_NAMES)[number];

export type SidebarNestingShelves<T> = Readonly<Record<SidebarNestingShelfName, readonly T[]>>;

export interface SidebarNestingSection<T> {
  readonly shelves: SidebarNestingShelves<T>;
  /**
   * A collapsed (hidden) project section. Rows never nest across a collapsed
   * boundary: a child in a collapsed section stays hidden there, and a child
   * in a visible section never moves under an origin that is hidden.
   */
  readonly collapsed?: boolean;
}

export interface SidebarNestedRow<T> {
  readonly thread: T;
  /** Nested rows are intentionally one visual level deep, including grandchildren. */
  readonly depth: 0 | 1;
  /** The immediate origin, useful for a row that is itself a parent. */
  readonly parentKey: string | null;
  readonly hasChildren: boolean;
}

export interface SidebarNestingStatusRollup {
  readonly needsYou: boolean;
  readonly running: boolean;
}

export interface SidebarNestingResult<T> {
  readonly sections: readonly SidebarNestingSection<SidebarNestedRow<T>>[];
  readonly statusRollupByKey: ReadonlyMap<string, SidebarNestingStatusRollup>;
}

/**
 * Build the visible sidebar order without changing server order or payloads.
 * Each shelf is processed independently, which keeps pinned/active/snoozed/
 * settled boundaries intact. Project sections are only a presentation split:
 * a child can move into its origin's section when the origin is visible.
 */
export function buildSidebarNesting<T>(input: {
  readonly sections: readonly SidebarNestingSection<T>[];
  readonly enabled: boolean;
  readonly collapsedKeys: ReadonlySet<string>;
  readonly keyOf: (thread: T) => string;
  /** Return null when the origin is archived or absent from the visible list. */
  readonly originKeyOf: (thread: T) => string | null;
  readonly statusOf: (thread: T) => "needs-you" | "running" | null;
}): SidebarNestingResult<T> {
  const emptyRollups = new Map<string, SidebarNestingStatusRollup>();
  if (!input.enabled) {
    return {
      sections: input.sections.map((section) => ({
        shelves: Object.fromEntries(
          SIDEBAR_NESTING_SHELF_NAMES.map((name) => [
            name,
            section.shelves[name].map((thread) => ({
              thread,
              depth: 0 as const,
              parentKey: null,
              hasChildren: false,
            })),
          ]),
        ) as unknown as SidebarNestingShelves<SidebarNestedRow<T>>,
      })),
      statusRollupByKey: emptyRollups,
    };
  }

  const shelvesByName = new Map<
    SidebarNestingShelfName,
    readonly SidebarNestingSection<SidebarNestedRow<T>>[]
  >();
  const statusRollupByKey = new Map<string, SidebarNestingStatusRollup>();

  for (const shelfName of SIDEBAR_NESTING_SHELF_NAMES) {
    const shelfSections = input.sections.map((section) => ({
      threads: section.shelves[shelfName],
    }));
    const locations = new Map<string, { section: number; thread: T }>();
    for (const [section, shelf] of shelfSections.entries()) {
      for (const thread of shelf.threads) {
        locations.set(input.keyOf(thread), { section, thread });
      }
    }

    // Resolve each ancestor chain once. The local path index handles cycles,
    // while the reverse pass caches every acyclic prefix for later lookups.
    const parentByKey = new Map<string, string | null>();
    for (const [key, location] of locations) {
      const originKey = input.originKeyOf(location.thread);
      const origin = originKey === null || originKey === key ? undefined : locations.get(originKey);
      if (origin === undefined) {
        parentByKey.set(key, null);
        continue;
      }
      // Cross-section nesting moves the row into the origin's section, so it
      // must not cross a collapsed boundary in either direction.
      const crossesCollapsedSection =
        origin.section !== location.section &&
        (input.sections[origin.section]?.collapsed === true ||
          input.sections[location.section]?.collapsed === true);
      parentByKey.set(key, crossesCollapsedSection ? null : originKey!);
    }
    const rootByKey = new Map<string, string>();
    for (const key of locations.keys()) {
      if (rootByKey.has(key)) continue;
      const path: string[] = [];
      const pathIndex = new Map<string, number>();
      let current = key;
      let resolvedRoot: string | null = null;
      while (true) {
        const cachedRoot = rootByKey.get(current);
        if (cachedRoot !== undefined) {
          resolvedRoot = cachedRoot;
          break;
        }
        const cycleStart = pathIndex.get(current);
        if (cycleStart !== undefined) {
          // Treat a relationship cycle as independent roots. This keeps the
          // malformed graph finite and leaves acyclic prefixes nestable.
          for (const cycleKey of path.slice(cycleStart)) {
            rootByKey.set(cycleKey, cycleKey);
          }
          resolvedRoot = rootByKey.get(current)!;
          break;
        }
        pathIndex.set(current, path.length);
        path.push(current);
        const parentKey = parentByKey.get(current) ?? null;
        if (parentKey === null) {
          resolvedRoot = current;
          break;
        }
        current = parentKey;
      }
      for (let index = path.length - 1; index >= 0; index -= 1) {
        const pathKey = path[index]!;
        if (!rootByKey.has(pathKey)) rootByKey.set(pathKey, resolvedRoot!);
      }
    }

    // The maps below are built in source order, so descendant runs retain the
    // existing shelf sort without a per-root splice or rescan.
    const childrenByKey = new Map<string, string[]>();
    const descendantsByRoot = new Map<string, string[]>();
    for (const key of locations.keys()) {
      const rootKey = rootByKey.get(key)!;
      if (key !== rootKey) {
        const descendants = descendantsByRoot.get(rootKey) ?? [];
        descendants.push(key);
        descendantsByRoot.set(rootKey, descendants);
      }
      const parentKey = parentByKey.get(key) ?? null;
      if (parentKey !== null && rootByKey.get(parentKey) === rootKey && parentKey !== key) {
        const children = childrenByKey.get(parentKey) ?? [];
        children.push(key);
        childrenByKey.set(parentKey, children);
      }
    }

    // Compute collapsed visibility and descendant status in tree walks. Each
    // edge is visited once; no descendant needs to walk its full ancestry.
    const hiddenByCollapsedAncestor = new Map<string, boolean>();
    const subtreeStatusByKey = new Map<string, SidebarNestingStatusRollup>();
    for (const key of locations.keys()) {
      if (rootByKey.get(key) !== key) continue;
      const visibilityStack: Array<{ key: string; hidden: boolean }> = [{ key, hidden: false }];
      while (visibilityStack.length > 0) {
        const current = visibilityStack.pop()!;
        hiddenByCollapsedAncestor.set(current.key, current.hidden);
        const children = childrenByKey.get(current.key) ?? [];
        for (let index = children.length - 1; index >= 0; index -= 1) {
          const childKey = children[index]!;
          visibilityStack.push({
            key: childKey,
            hidden: current.hidden || input.collapsedKeys.has(current.key),
          });
        }
      }

      const statusStack: Array<{ key: string; expanded: boolean }> = [{ key, expanded: false }];
      while (statusStack.length > 0) {
        const current = statusStack.pop()!;
        const children = childrenByKey.get(current.key) ?? [];
        if (!current.expanded) {
          statusStack.push({ key: current.key, expanded: true });
          for (let index = children.length - 1; index >= 0; index -= 1) {
            statusStack.push({ key: children[index]!, expanded: false });
          }
          continue;
        }
        let descendantStatus: SidebarNestingStatusRollup = {
          needsYou: false,
          running: false,
        };
        for (const childKey of children) {
          const childStatus = subtreeStatusByKey.get(childKey)!;
          descendantStatus = {
            needsYou: descendantStatus.needsYou || childStatus.needsYou,
            running: descendantStatus.running || childStatus.running,
          };
        }
        if (descendantStatus.needsYou || descendantStatus.running) {
          statusRollupByKey.set(current.key, descendantStatus);
        }
        const ownStatus = input.statusOf(locations.get(current.key)!.thread);
        subtreeStatusByKey.set(current.key, {
          needsYou: descendantStatus.needsYou || ownStatus === "needs-you",
          running: descendantStatus.running || ownStatus === "running",
        });
      }
    }

    const nestedSections: SidebarNestingSection<SidebarNestedRow<T>>[] = shelfSections.map(
      (section) => {
        const rows: SidebarNestedRow<T>[] = [];
        for (const thread of section.threads) {
          const key = input.keyOf(thread);
          if (rootByKey.get(key) !== key) continue;
          rows.push({
            thread,
            depth: 0,
            parentKey: null,
            hasChildren: (childrenByKey.get(key)?.length ?? 0) > 0,
          });
          if (input.collapsedKeys.has(key)) continue;
          // A root owns one complete descendant run, including children from
          // another project section. This preserves the original mixed order.
          for (const descendantKey of descendantsByRoot.get(key) ?? []) {
            if (hiddenByCollapsedAncestor.get(descendantKey)) continue;
            const descendant = locations.get(descendantKey);
            if (!descendant) continue;
            rows.push({
              thread: descendant.thread,
              depth: 1,
              parentKey: parentByKey.get(descendantKey) ?? null,
              hasChildren: (childrenByKey.get(descendantKey)?.length ?? 0) > 0,
            });
          }
        }
        return {
          shelves: {
            pinned: [],
            active: [],
            snoozed: [],
            settled: [],
            visibleSnoozed: [],
            renderedSettled: [],
            [shelfName]: rows,
          } as SidebarNestingShelves<SidebarNestedRow<T>>,
        };
      },
    );

    shelvesByName.set(shelfName, nestedSections);
  }

  return {
    sections: input.sections.map((_, sectionIndex) => ({
      shelves: Object.fromEntries(
        SIDEBAR_NESTING_SHELF_NAMES.map((name) => [
          name,
          shelvesByName.get(name)![sectionIndex]!.shelves[name],
        ]),
      ) as SidebarNestingShelves<SidebarNestedRow<T>>,
    })),
    statusRollupByKey,
  };
}
