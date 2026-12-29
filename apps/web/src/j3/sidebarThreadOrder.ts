import { useSyncExternalStore } from "react";

const STORAGE_KEY = "j3:project-thread-order";

type ProjectOrderMap = Record<string, ReadonlyArray<string>>;

let cache: ProjectOrderMap = readStored();
const listeners = new Set<() => void>();

function readStored(): ProjectOrderMap {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out: ProjectOrderMap = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (Array.isArray(value)) {
        out[key] = value.filter((item): item is string => typeof item === "string");
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeStored(next: ProjectOrderMap): void {
  cache = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / private-mode errors.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useJ3ProjectThreadOrder(): ProjectOrderMap {
  return useSyncExternalStore(
    subscribe,
    () => cache,
    () => ({}),
  );
}

/** Sorts a project's top-level threads using the user's dragged order when present. */
export function applyProjectThreadOrder<T>(
  projectKey: string,
  threads: ReadonlyArray<T>,
  keyOf: (thread: T) => string,
  orderMap: ProjectOrderMap,
): T[] {
  const custom = orderMap[projectKey];
  if (!custom || custom.length === 0) return [...threads];
  const rank = new Map(custom.map((key, index) => [key, index] as const));
  return [...threads].sort((left, right) => {
    const leftRank = rank.get(keyOf(left));
    const rightRank = rank.get(keyOf(right));
    if (leftRank !== undefined && rightRank !== undefined) return leftRank - rightRank;
    // Newly created threads sit at the top ahead of previously ordered items.
    if (leftRank === undefined && rightRank !== undefined) return -1;
    if (leftRank !== undefined && rightRank === undefined) return 1;
    return 0;
  });
}

/** Persists a drag-reorder of `activeKey` before or after `targetKey` inside `projectKey`. */
export function reorderProjectThread(
  projectKey: string,
  activeKey: string,
  targetKey: string,
  position: "before" | "after",
  currentVisibleKeys: ReadonlyArray<string>,
): void {
  if (activeKey === targetKey) return;
  const existing = cache[projectKey] ?? [];
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const key of [...currentVisibleKeys, ...existing]) {
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(key);
    }
  }
  const withoutActive = merged.filter((key) => key !== activeKey);
  const targetIndex = withoutActive.indexOf(targetKey);
  if (targetIndex === -1) return;
  const insertAt = position === "after" ? targetIndex + 1 : targetIndex;
  withoutActive.splice(insertAt, 0, activeKey);
  writeStored({ ...cache, [projectKey]: withoutActive });
}
