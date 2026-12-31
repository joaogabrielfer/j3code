import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

type Thread = EnvironmentThreadShell;

export interface SidebarTreeRow {
  readonly thread: Thread;
  /** 0 beside its section or project, one more for each thread it hangs from. */
  readonly depth: number;
  /** Number of direct child subagents/forks hanging under this thread. */
  readonly childCount: number;
  /** Whether this thread's direct children are currently expanded. */
  readonly expanded: boolean;
}

const MAX_DEPTH = 4;
const keyOf = (thread: Pick<Thread, "environmentId">, id: string) =>
  `${thread.environmentId}:${id}`;

/** The thread this one came from: the one it was forked off, or the one whose agent started it. */
const parentIdOf = (thread: Thread) =>
  thread.forkedFrom?.type === "run" ? thread.forkedFrom.threadId : thread.lineage.parentThreadId;

const ROOM_WORKER_TITLE_RE = /^(?:#|⇄\s)[^\n]+\s·\s@/;

/** Room worker side-chats (#room · @bot or ⇄ dm · @bot) are internal execution threads and stay out of the sidebar. */
export const isRoomWorkerThread = (thread: Thread) =>
  thread.lineage.sideChat === true && ROOM_WORKER_TITLE_RE.test(thread.title);

export const isInnerThread = (thread: Thread) =>
  thread.lineage.workflowStep !== true &&
  !isRoomWorkerThread(thread) &&
  (thread.lineage.relationshipToParent === "subagent" || thread.lineage.sideChat === true);

/**
 * Hangs each thread under the nearest one it came from that is listed too. A family stands where
 * its first listed member stood, so a child that needs the user still brings its family up.
 * Parents with children are collapsed by default unless listed in `expandedKeys` or an ancestor
 * of the currently open `routeThreadKey`.
 */
export function arrangeSidebarTree(
  threads: ReadonlyArray<Thread>,
  inner: ReadonlyArray<Thread>,
  everything: ReadonlyMap<string, Thread>,
  options?: {
    readonly expandedKeys?: Partial<Record<string, true>>;
    readonly routeThreadKey?: string | null;
  },
): SidebarTreeRow[] {
  const members = new Map(
    [...inner, ...threads].map((thread) => [keyOf(thread, thread.id), thread]),
  );
  const listedParent = (thread: Thread) => {
    const seen = new Set([keyOf(thread, thread.id)]);
    let id = parentIdOf(thread);
    while (id !== null) {
      const key = keyOf(thread, id);
      if (seen.has(key)) return null;
      if (members.has(key)) return key;
      seen.add(key);
      const parent = everything.get(key);
      id = parent ? parentIdOf(parent) : null;
    }
    return null;
  };
  const parents = new Map<string, string>();
  const children = new Map<string, Thread[]>();
  for (const [key, thread] of members) {
    const parent = listedParent(thread);
    if (parent === null) continue;
    parents.set(key, parent);
    children.set(parent, [...(children.get(parent) ?? []), thread]);
  }
  // Auto-expand ancestors of the active route thread so the currently open subagent is reachable.
  const routeAncestors = new Set<string>();
  if (options?.routeThreadKey) {
    let cur = parents.get(options.routeThreadKey);
    while (cur && !routeAncestors.has(cur)) {
      routeAncestors.add(cur);
      cur = parents.get(cur);
    }
  }
  const rows: SidebarTreeRow[] = [];
  const placed = new Set<string>();
  const place = (thread: Thread, depth: number) => {
    const key = keyOf(thread, thread.id);
    if (placed.has(key)) return;
    placed.add(key);
    const directChildren = children.get(key) ?? [];
    const expanded =
      directChildren.length > 0 &&
      (options?.expandedKeys?.[key] === true || routeAncestors.has(key));
    rows.push({
      thread,
      depth: Math.min(depth, MAX_DEPTH),
      childCount: directChildren.length,
      expanded,
    });
    if (expanded) {
      for (const child of directChildren) place(child, depth + 1);
    }
  };
  for (const thread of threads) {
    let root = keyOf(thread, thread.id);
    const path = new Set([root]);
    for (let up = parents.get(root); up && !path.has(up); up = parents.get(up)) {
      path.add(up);
      root = up;
    }
    place(members.get(root)!, 0);
  }
  return rows;
}
