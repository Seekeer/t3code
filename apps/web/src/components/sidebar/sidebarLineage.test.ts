import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isSidebarListedLineage } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import {
  buildSidebarLineageForest,
  flattenSidebarLineage,
  resolveSidebarLineageRowKey,
  sidebarChildOrderKeyForDrop,
  sidebarLineageTopKey,
  type SidebarLineageThread,
} from "./sidebarLineage";

const environmentId = EnvironmentId.make("env");

function thread(
  id: string,
  options: {
    readonly parent?: string;
    readonly projectId?: string;
    readonly sidebarParent?: string | null;
    readonly sidebarOrderKey?: string;
    readonly relationship?: "subagent" | "fork";
    readonly root?: string;
    readonly sideChat?: boolean;
    readonly createdAt?: string;
  } = {},
): SidebarLineageThread {
  return {
    environmentId,
    projectId: ProjectId.make(options.projectId ?? "project"),
    id: ThreadId.make(id),
    createdAt: options.createdAt ?? "2026-01-01T00:00:00.000Z",
    lineage: {
      parentThreadId: options.parent === undefined ? null : ThreadId.make(options.parent),
      relationshipToParent:
        options.parent === undefined ? null : (options.relationship ?? "subagent"),
      rootThreadId: ThreadId.make(options.root ?? options.parent ?? id),
      ...(options.sidebarParent === undefined
        ? {}
        : {
            sidebarPlacement: {
              parentThreadId:
                options.sidebarParent === null ? null : ThreadId.make(options.sidebarParent),
              ...(options.sidebarOrderKey === undefined
                ? {}
                : { orderKey: options.sidebarOrderKey }),
            },
          }),
      ...(options.sideChat ? { sideChat: true } : {}),
    },
  };
}

const key = (id: string) => `${environmentId}:${id}`;

function tree(
  threads: ReadonlyArray<SidebarLineageThread>,
  options: {
    readonly candidates?: ReadonlyArray<SidebarLineageThread>;
    readonly expanded?: Record<string, boolean>;
    readonly idle?: ReadonlyArray<string>;
  } = {},
) {
  const candidates = options.candidates ?? threads;
  const forest = buildSidebarLineageForest({ candidates, threads });
  const roots = candidates.filter(
    (candidate) =>
      !forest.nested.has(key(candidate.id)) && isSidebarListedLineage(candidate.lineage),
  );
  const rows = flattenSidebarLineage({
    roots,
    forest,
    expandedByKey: options.expanded ?? {},
    unloadedParentKeys: new Set((options.idle ?? []).map(key)),
  });
  return {
    forest,
    rows,
    shape: rows.map((row) => `${"  ".repeat(row.depth)}${row.thread.id}`),
  };
}

describe("buildSidebarLineageForest", () => {
  it("preserves siblings with the same launch timestamp around concurrent insertions", () => {
    const root = thread("root");
    const first = thread("a", { parent: "root" });
    const last = thread("b", { parent: "root" });
    const siblings = [first, last];
    const orderKey = (id: string) =>
      sidebarChildOrderKeyForDrop(siblings, root.id, ThreadId.make(id), last.id, "before")!;
    const moved = (id: string, key: string) =>
      thread(id, { sidebarParent: "root", sidebarOrderKey: key });
    const x = orderKey("x");
    const y = orderKey("y");
    expect(x).not.toBe(y);
    expect(tree([root, first, last, moved("y", y), moved("x", x)]).shape).toEqual([
      "root",
      "  a",
      "  x",
      "  y",
      "  b",
    ]);
  });

  it("keeps forks in their own project, including chains through filtered parents", () => {
    const root = thread("root", { projectId: "one" });
    const middle = thread("middle", { parent: "root", relationship: "fork", projectId: "two" });
    const child = thread("child", { parent: "middle", relationship: "fork", projectId: "one" });
    const result = tree([root, middle, child], {
      expanded: { [key("root")]: true },
      candidates: [root, child],
    });
    expect(result.shape).toEqual(["root", "child"]);
    expect(tree([root, middle]).forest.nested.size).toBe(0);
  });

  it("nests subagents and forks recursively in launch order", () => {
    const threads = [
      thread("root"),
      thread("late", { parent: "root", createdAt: "2026-01-03T00:00:00.000Z" }),
      thread("early", { parent: "root", createdAt: "2026-01-02T00:00:00.000Z" }),
      thread("fork", {
        parent: "root",
        relationship: "fork",
        createdAt: "2026-01-04T00:00:00.000Z",
      }),
      thread("grandchild", { parent: "early", root: "root" }),
      thread("great", { parent: "grandchild", root: "root" }),
      thread("fork-worker", { parent: "fork", root: "root" }),
    ];
    const allOpen = Object.fromEntries(threads.map((entry) => [key(entry.id), true]));
    expect(tree(threads, { expanded: allOpen }).shape).toEqual([
      "root",
      "  early",
      "    grandchild",
      "      great",
      "  late",
      "  fork",
      "    fork-worker",
    ]);
  });

  it.each(["subagent", "fork"] as const)(
    "moves a %s and its descendants independently of the fork history",
    (relationship) => {
      const placed = (sidebarParent: string | null) =>
        tree(
          [
            thread("root"),
            thread("middle", { parent: "root", relationship: "fork" }),
            thread("child", { parent: "middle", relationship, root: "root", sidebarParent }),
            thread("leaf", { parent: "child", relationship: "fork", root: "root" }),
          ],
          { expanded: { [key("root")]: true, [key("child")]: true } },
        ).shape;
      expect(placed("root")).toEqual(["root", "  child", "    leaf", "  middle"]);
      expect(placed(null)).toEqual(["root", "  middle", "child", "  leaf"]);
    },
  );

  it("promotes a fork whose parent cannot render and hides such a subagent", () => {
    const threads = [
      thread("fork", { parent: "gone", relationship: "fork", root: "gone" }),
      thread("orphan", { parent: "gone", root: "gone" }),
      thread("fork-worker", { parent: "fork", root: "gone" }),
    ];
    expect(tree(threads, { expanded: { [key("fork")]: true } }).shape).toEqual([
      "fork",
      "  fork-worker",
    ]);
  });

  it("nests a fork only in its own section and a settled subsession in any", () => {
    const threads = [
      thread("parent"),
      thread("fork", { parent: "parent", relationship: "fork" }),
      thread("worker", { parent: "parent" }),
      thread("fork-worker", { parent: "fork", root: "parent" }),
      thread("launched", { sidebarParent: "parent" }),
    ];
    const nestedWith = (
      placed: ReadonlyArray<string>,
      sections: Readonly<Record<string, string>>,
    ) =>
      [
        ...buildSidebarLineageForest({
          candidates: threads,
          threads,
          placement: {
            placed: new Set(placed.map(key)),
            sectionOf: new Map(Object.entries(sections).map(([id, section]) => [key(id), section])),
          },
        }).nested,
      ].toSorted();
    expect(nestedWith(["fork"], { parent: "settled", fork: "active" })).toEqual([
      key("fork-worker"),
    ]);
    expect(nestedWith(["parent", "fork"], { parent: "settled", fork: "active" })).toEqual([
      key("fork-worker"),
      key("launched"),
      key("worker"),
    ]);
    expect(nestedWith(["parent", "fork"], { parent: "active", fork: "active" })).toEqual([
      key("fork"),
      key("fork-worker"),
      key("launched"),
      key("worker"),
    ]);
    // A settled subsession stays under its active parent; a settled fork goes to Settled.
    expect(
      nestedWith(["parent", "fork", "launched"], {
        parent: "active",
        fork: "settled",
        worker: "settled",
        launched: "settled",
      }),
    ).toEqual([key("fork-worker"), key("launched"), key("worker")]);
  });

  it("attaches past ancestors that cannot render", () => {
    const archivedMiddle = thread("middle", { parent: "root" });
    const threads = [
      thread("root"),
      archivedMiddle,
      thread("under-archived", { parent: "middle", root: "root" }),
      thread("under-missing", { parent: "missing", root: "root" }),
      thread("side-chat", { parent: "root", relationship: "fork", sideChat: true }),
      thread("under-side-chat", { parent: "side-chat", root: "root" }),
    ];
    const candidates = threads.filter(
      (entry) => entry !== archivedMiddle && entry.lineage.sideChat !== true,
    );
    expect(tree(threads, { candidates, expanded: { [key("root")]: true } }).shape).toEqual([
      "root",
      "  under-archived",
      "  under-missing",
      "  under-side-chat",
    ]);
  });

  it("renders each thread of a lineage cycle once", () => {
    const threads = [
      thread("a", { parent: "b", relationship: "fork" }),
      thread("b", { parent: "a", relationship: "fork" }),
      thread("self", { parent: "self", relationship: "fork" }),
      thread("sub-a", { parent: "sub-b" }),
      thread("sub-b", { parent: "sub-a" }),
    ];
    const { shape } = tree(threads, { expanded: { [key("b")]: true, [key("a")]: true } });
    expect(shape.toSorted()).toEqual(["  a", "b", "self"]);
  });
});

describe("flattenSidebarLineage", () => {
  it("opens every level by default and respects explicit collapses", () => {
    const threads = [
      thread("root"),
      thread("fork", { parent: "root", relationship: "fork" }),
      thread("worker", { parent: "fork", root: "root" }),
    ];
    expect(tree(threads).shape).toEqual(["root", "  fork", "    worker"]);
    expect(tree(threads, { expanded: { [key("fork")]: false } }).shape).toEqual(["root", "  fork"]);
    expect(tree(threads, { expanded: { [key("root")]: false } }).shape).toEqual(["root"]);
  });

  it("marks parents expandable from known children or omitted idle ones", () => {
    const { rows } = tree(
      [thread("parent"), thread("child", { parent: "parent" }), thread("lone"), thread("idle")],
      {
        idle: ["idle"],
      },
    );
    expect(rows.map((row) => [row.thread.id, row.expandable, row.expanded])).toEqual([
      ["parent", true, true],
      ["child", false, false],
      ["lone", false, false],
      ["idle", true, true],
    ]);
  });

  it("draws guides that continue past every child but the last", () => {
    const threads = [
      thread("root"),
      thread("first", { parent: "root", createdAt: "2026-01-02T00:00:00.000Z" }),
      thread("nested", { parent: "first", root: "root" }),
      thread("last", { parent: "root", createdAt: "2026-01-03T00:00:00.000Z" }),
    ];
    const allOpen = Object.fromEntries(threads.map((entry) => [key(entry.id), true]));
    expect(
      tree(threads, { expanded: allOpen }).rows.map((row) => [
        row.thread.id,
        row.parentKey,
        row.guides,
      ]),
    ).toEqual([
      ["root", null, []],
      ["first", key("root"), [true]],
      ["nested", key("first"), [true, false]],
      ["last", key("root"), [false]],
    ]);
  });
});

describe("resolveSidebarLineageRowKey", () => {
  it("stands an open thread in for itself, else for its nearest rendered ancestor", () => {
    const threads = [
      thread("root"),
      thread("child", { parent: "root" }),
      thread("grandchild", { parent: "child", root: "root" }),
    ];
    const { forest, rows } = tree(threads, { expanded: { [key("child")]: false } });
    const rendered = new Set(rows.map((row) => row.key));
    expect(resolveSidebarLineageRowKey(key("child"), forest, rendered)).toBe(key("child"));
    expect(resolveSidebarLineageRowKey(key("grandchild"), forest, rendered)).toBe(key("child"));
    expect(resolveSidebarLineageRowKey(key("elsewhere"), forest, rendered)).toBeNull();
    expect(sidebarLineageTopKey(key("grandchild"), forest)).toBe(key("root"));
  });
});
