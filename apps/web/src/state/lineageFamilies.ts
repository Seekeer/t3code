import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { useEffect, useState } from "react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentSnapshotAtom } from "./shell";
import { threadFamilies } from "./threads";

/** Keeps each family in the thread lists while mounted, for children the shell left out. */
export function useMountedThreadFamilies(
  roots: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly threadId: ThreadId }>,
) {
  const rootsKey = [
    ...new Set(
      roots.map(({ environmentId, threadId }) => JSON.stringify([environmentId, threadId])),
    ),
  ]
    .toSorted()
    .join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts the thread families of open sidebar parents into the family registry while shown
  useEffect(() => {
    const releases = (rootsKey === "" ? [] : rootsKey.split("\n")).map((root) => {
      const [environmentId, threadId] = JSON.parse(root) as [EnvironmentId, ThreadId];
      return threadFamilies.mount(appAtomRegistry, environmentId, threadId);
    });
    return () => {
      for (const release of releases) release();
    };
  }, [rootsKey]);
}

const emptyLineages: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell["lineage"]> = new Map();
const noLineages = Atom.make(emptyLineages);
const shellRows = Atom.family((id: EnvironmentId) =>
  Atom.make((get) => get(environmentSnapshotAtom(id))?.threads),
);
const shellLineages = Atom.family((id: EnvironmentId) =>
  Atom.make((get) => {
    const rows = get(shellRows(id));
    return rows ? new Map(rows.map((row) => [row.id, row.lineage])) : emptyLineages;
  }),
);

/** Look at the base shell: rows from an existing family read must not release that same read. */
function openThreadFamilyId(
  lineages: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell["lineage"]>,
  id: ThreadId,
  knownRoot: ThreadId | null,
): ThreadId | null {
  const start = lineages.get(id);
  if (!start) return knownRoot ?? id;
  let parent = start.parentThreadId;
  const seen = new Set([id]);
  while (parent !== null && !seen.has(parent)) {
    const lineage = lineages.get(parent);
    if (!lineage) return start.rootThreadId;
    seen.add(parent);
    parent = lineage.parentThreadId;
  }
  return null;
}

export function useOpenThreadFamily(
  ref: ScopedThreadRef | null,
  ready: boolean,
  knownRoot: ThreadId | null,
) {
  const eligible = ready && ref !== null;
  const family = useAtomValue(
    eligible ? shellLineages(ref.environmentId) : noLineages,
    (lineages) => (eligible ? openThreadFamilyId(lineages, ref.threadId, knownRoot) : null),
  );
  // A cold deep link starts with only its member ID. Keep that query when it reveals the root.
  const [cold, setCold] = useState<ScopedThreadRef | null>(null);
  const coldRoute =
    cold !== null && cold.environmentId === ref?.environmentId && cold.threadId === ref.threadId;
  const nextCold =
    eligible && family !== null && (coldRoute || (knownRoot === null && family === ref.threadId))
      ? coldRoute
        ? cold
        : ref
      : null;
  if (nextCold !== cold) setCold(nextCold);
  useMountedThreadFamilies(
    eligible && family !== null
      ? [{ environmentId: ref.environmentId, threadId: nextCold?.threadId ?? family }]
      : [],
  );
}
