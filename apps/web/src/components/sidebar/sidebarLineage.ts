import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { isSidebarListedLineage, sidebarParentThreadId } from "@t3tools/contracts/orchestrationV2";
import { LEADING_ORDER_TIER, pinOrderKeyBetween } from "@t3tools/shared/pinOrderKey";
import type { SidebarInsertionEdge } from "../Sidebar.logic";

export type SidebarLineageThread = Pick<
  EnvironmentThreadShell,
  "environmentId" | "projectId" | "id" | "lineage" | "createdAt"
>;

/** Which candidate rows render under which parent, by thread key. */
export interface SidebarLineageForest<T> {
  /** Rows that render under a parent, so sections leave them out. */
  readonly nested: ReadonlySet<string>;
  readonly parentByKey: ReadonlyMap<string, string>;
  /** Launch order with explicit placements interleaved. */
  readonly childrenByKey: ReadonlyMap<string, ReadonlyArray<T>>;
}

export interface SidebarLineageRow<T> {
  readonly thread: T;
  readonly key: string;
  readonly depth: number;
  readonly parentKey: string | null;
  /** Known children, or idle subagents the shell left out. */
  readonly expandable: boolean;
  readonly expanded: boolean;
  /**
   * One entry per level from 1 to `depth`: whether that level's guide line continues below this
   * row. The last entry is the row's own connector, false at its parent's last child.
   */
  readonly guides: ReadonlyArray<boolean>;
}

const keyOf = (thread: Pick<SidebarLineageThread, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

const utf8 = new TextEncoder();
function alphabeticalBytes(value: string) {
  let encoded = "";
  for (const byte of utf8.encode(value)) {
    encoded += String.fromCharCode(98 + Math.floor(byte / 25), 98 + (byte % 25));
  }
  return encoded;
}

function sidebarChildOrderKey(thread: SidebarLineageThread, parentId: ThreadId) {
  const placement = thread.lineage.sidebarPlacement;
  return placement?.parentThreadId === parentId && placement.orderKey !== undefined
    ? placement.orderKey
    : `${LEADING_ORDER_TIER}${alphabeticalBytes(thread.createdAt + "\0" + thread.id)}an`;
}

export function sidebarChildOrderKeyForDrop(
  siblings: readonly SidebarLineageThread[],
  parentId: ThreadId,
  sourceId: ThreadId,
  targetId: ThreadId,
  edge: SidebarInsertionEdge,
): string | null {
  const others = siblings.filter((thread) => thread.id !== sourceId);
  const index = others.findIndex((thread) => thread.id === targetId);
  if (index === -1) return null;
  const slot = index + Number(edge === "after");
  const previous = others[slot - 1];
  const next = others[slot];
  const upper = next ? sidebarChildOrderKey(next, parentId) : null;
  const midpoint = pinOrderKeyBetween(
    previous ? sidebarChildOrderKey(previous, parentId) : null,
    upper,
  );
  if (midpoint === null) return null;
  // Distinct concurrent moves into one gap need distinct keys, still below the upper bound.
  const suffix = upper?.startsWith(midpoint)
    ? (/^a*/.exec(upper.slice(midpoint.length))?.[0] ?? "")
    : "";
  return `${midpoint}${suffix}a${alphabeticalBytes(sourceId)}n`;
}

export function resolveSidebarInsertionMarker(
  orderedKeys: readonly string[],
  rows: ReadonlyMap<string, SidebarLineageRow<SidebarLineageThread>>,
  rootSections: ReadonlyMap<string, string>,
  key: string,
  edge: SidebarInsertionEdge,
) {
  const row = rows.get(key);
  if (!row || edge === "before") return { key, edge, depth: row?.depth ?? 0 };
  let last = key;
  for (let i = orderedKeys.indexOf(key) + 1; i < orderedKeys.length; i++) {
    const next = rows.get(orderedKeys[i]!);
    if (!next) break;
    if (next.depth <= row.depth) {
      if (
        next.parentKey === row.parentKey &&
        (row.parentKey !== null || rootSections.get(next.key) === rootSections.get(key))
      ) {
        return { key: next.key, edge: "before" as const, depth: row.depth };
      }
      break;
    }
    last = next.key;
  }
  return { key: row.depth === 0 ? key : last, edge, depth: row.depth };
}

/**
 * Nests each candidate under its nearest rendering ancestor by stored lineage; a subagent whose
 * chain breaks falls back to its root, and a thread with its own section nests only within it,
 * except a settled thread that is not a fork.
 * Otherwise a thread is top-level when placed (by default, when listed). Cycles are cut where met.
 */
export function buildSidebarLineageForest<T extends SidebarLineageThread>(input: {
  readonly candidates: ReadonlyArray<T>;
  readonly threads: ReadonlyArray<SidebarLineageThread>;
  readonly placement?: {
    /** Rows the sidebar places top-level; a parent outside them cannot hold children. */
    readonly placed: ReadonlySet<string>;
    readonly sectionOf: ReadonlyMap<string, string>;
  };
}): SidebarLineageForest<T> {
  const { placement } = input;
  const threadByKey = new Map(input.threads.map((thread) => [keyOf(thread), thread] as const));
  const candidateByKey = new Map(
    input.candidates.map((thread) => [keyOf(thread), thread] as const),
  );

  const nearestCandidateAncestor = (thread: T): string | undefined => {
    const refKey = (id: ThreadId) => keyOf({ environmentId: thread.environmentId, id });
    const visited = new Set([keyOf(thread)]);
    let parentId = sidebarParentThreadId(thread.lineage);
    while (parentId !== null) {
      const parentKey = refKey(parentId);
      if (visited.has(parentKey)) return undefined;
      const candidate = candidateByKey.get(parentKey);
      if (candidate !== undefined)
        return candidate.projectId === thread.projectId ? parentKey : undefined;
      visited.add(parentKey);
      const parent = threadByKey.get(parentKey);
      if (parent !== undefined && parent.projectId !== thread.projectId) return undefined;
      if (parent === undefined) {
        const rootKey = refKey(thread.lineage.rootThreadId);
        return thread.lineage.relationshipToParent === "subagent" &&
          !visited.has(rootKey) &&
          candidateByKey.get(rootKey)?.projectId === thread.projectId
          ? rootKey
          : undefined;
      }
      parentId = sidebarParentThreadId(parent.lineage);
    }
    return undefined;
  };

  const parentByKey = new Map<string, string>();
  for (const [key, thread] of candidateByKey) {
    const parentKey = nearestCandidateAncestor(thread);
    if (parentKey !== undefined) parentByKey.set(key, parentKey);
  }

  // A row renders when its parent renders or it is top-level. A row whose parent cannot render,
  // including one met again around a cycle, is cut loose to the top level.
  const renders = new Map<string, boolean | "visiting">();
  const rowSection = new Map<string, string | undefined>();
  const resolve = (key: string): boolean => {
    const known = renders.get(key);
    if (known === "visiting") return false;
    if (known !== undefined) return known;
    renders.set(key, "visiting");
    const parentKey = parentByKey.get(key);
    const ownSection = placement?.sectionOf.get(key);
    let rendered: boolean;
    if (
      parentKey !== undefined &&
      resolve(parentKey) &&
      (ownSection === undefined ||
        ownSection === rowSection.get(parentKey) ||
        // A subsession settles after each task and stays with the thread it works for.
        (ownSection === "settled" &&
          candidateByKey.get(key)!.lineage.relationshipToParent !== "fork"))
    ) {
      rendered = true;
      rowSection.set(key, rowSection.get(parentKey));
    } else {
      parentByKey.delete(key);
      rowSection.set(key, ownSection);
      rendered =
        placement === undefined
          ? isSidebarListedLineage(candidateByKey.get(key)!.lineage)
          : placement.placed.has(key);
    }
    renders.set(key, rendered);
    return rendered;
  };

  const children = new Map<string, T[]>();
  for (const [key, thread] of candidateByKey) {
    if (!resolve(key)) continue;
    const parentKey = parentByKey.get(key);
    if (parentKey === undefined) continue;
    const siblings = children.get(parentKey);
    if (siblings === undefined) children.set(parentKey, [thread]);
    else siblings.push(thread);
  }
  for (const [parentKey, siblings] of children) {
    const parentId = candidateByKey.get(parentKey)!.id;
    if (!siblings.some((thread) => thread.lineage.sidebarPlacement?.orderKey !== undefined)) {
      siblings.sort((left, right) =>
        left.createdAt < right.createdAt
          ? -1
          : left.createdAt > right.createdAt
            ? 1
            : left.id < right.id
              ? -1
              : left.id > right.id
                ? 1
                : 0,
      );
      continue;
    }
    const keys = new Map(
      siblings.map((thread) => [thread, sidebarChildOrderKey(thread, parentId)]),
    );
    siblings.sort((left, right) => {
      const a = keys.get(left)!;
      const b = keys.get(right)!;
      return a < b ? -1 : a > b ? 1 : left.id.localeCompare(right.id);
    });
  }
  return { nested: new Set(parentByKey.keys()), parentByKey, childrenByKey: children };
}

/**
 * The visible rows under `roots`, in order. Parents start expanded unless explicitly collapsed.
 */
export function flattenSidebarLineage<T extends SidebarLineageThread>(input: {
  readonly roots: ReadonlyArray<T>;
  readonly forest: SidebarLineageForest<T>;
  readonly expandedByKey: Readonly<Record<string, boolean>>;
  /** Parents with children the shell left out, which load when the parent opens. */
  readonly unloadedParentKeys: ReadonlySet<string>;
}): SidebarLineageRow<T>[] {
  const { forest, expandedByKey, unloadedParentKeys } = input;
  const rows: SidebarLineageRow<T>[] = [];
  const visit = (thread: T, parentKey: string | null, guides: ReadonlyArray<boolean>): void => {
    const key = keyOf(thread);
    const children = forest.childrenByKey.get(key) ?? [];
    const expandable = children.length > 0 || unloadedParentKeys.has(key);
    const expanded = expandable && expandedByKey[key] !== false;
    rows.push({ thread, key, depth: guides.length, parentKey, expandable, expanded, guides });
    if (!expanded) return;
    children.forEach((child, index) => visit(child, key, [...guides, index < children.length - 1]));
  };
  for (const root of input.roots) visit(root, null, []);
  return rows;
}

/** The row that stands for `key`: itself when rendered, else its nearest rendered ancestor. */
export function resolveSidebarLineageRowKey(
  key: string,
  forest: Pick<SidebarLineageForest<unknown>, "parentByKey">,
  renderedKeys: Pick<ReadonlySet<string>, "has">,
): string | null {
  const visited = new Set<string>();
  let current: string | undefined = key;
  while (current !== undefined && !visited.has(current)) {
    if (renderedKeys.has(current)) return current;
    visited.add(current);
    current = forest.parentByKey.get(current);
  }
  return null;
}

/** The top-level row a nested row sits under, or `key` itself. */
export function sidebarLineageTopKey(
  key: string,
  forest: Pick<SidebarLineageForest<unknown>, "parentByKey">,
): string {
  const visited = new Set<string>();
  let current = key;
  while (!visited.has(current)) {
    visited.add(current);
    const parentKey = forest.parentByKey.get(current);
    if (parentKey === undefined) return current;
    current = parentKey;
  }
  return current;
}
