import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useEffect, useRef } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadStateAtom } from "~/state/threads";

const INTENT_DELAY_MS = 20;
// ThreadRouteView keeps visited threads warm longer, so hover only needs a short grace period.
const RELEASE_DELAY_MS = 2_000;
const PREFETCH_LIMIT = 3;

interface PrefetchEntry {
  dispose: () => void;
  holders: number;
}

interface PrefetchLease {
  isActive: () => boolean;
  release: () => void;
}

const prefetchedThreads = new Map<string, PrefetchEntry>();

function createLease(key: string, entry: PrefetchEntry): PrefetchLease {
  return {
    isActive: () => prefetchedThreads.get(key) === entry,
    release: () => {
      if (prefetchedThreads.get(key) !== entry) return;
      entry.holders -= 1;
      if (entry.holders > 0) return;
      prefetchedThreads.delete(key);
      entry.dispose();
    },
  };
}

function acquireThreadPrefetch(threadRef: ScopedThreadRef): PrefetchLease {
  const key = scopedThreadKey(threadRef);
  const existing = prefetchedThreads.get(key);
  if (existing !== undefined) {
    existing.holders += 1;
    prefetchedThreads.delete(key);
    prefetchedThreads.set(key, existing);
    return createLease(key, existing);
  }
  const entry: PrefetchEntry = {
    dispose: appAtomRegistry.mount(
      environmentThreadStateAtom(threadRef.environmentId, threadRef.threadId),
    ),
    holders: 1,
  };
  prefetchedThreads.set(key, entry);
  while (prefetchedThreads.size > PREFETCH_LIMIT) {
    const oldestKey = prefetchedThreads.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = prefetchedThreads.get(oldestKey);
    prefetchedThreads.delete(oldestKey);
    oldest?.dispose();
  }
  return createLease(key, entry);
}

/**
 * Loads a thread's detail once the pointer rests on its row, or at pointerdown, so the click
 * renders the timeline in its first frame instead of an empty one. The opened thread holds its own
 * subscription, so the row lets go soon after the pointer leaves.
 */
export function useThreadIntentPrefetch(threadRef: ScopedThreadRef) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lease = useRef<PrefetchLease | null>(null);
  const stop = () => {
    clearTimeout(timer.current);
    lease.current?.release();
    lease.current = null;
  };
  const start = () => {
    clearTimeout(timer.current);
    if (lease.current?.isActive()) return;
    lease.current?.release();
    lease.current = acquireThreadPrefetch(threadRef);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases a held thread subscription when the row unmounts
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      lease.current?.release();
      lease.current = null;
    },
    [],
  );
  return {
    onPointerEnter: (event: React.PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      clearTimeout(timer.current);
      timer.current = setTimeout(start, lease.current?.isActive() ? 0 : INTENT_DELAY_MS);
    },
    onPointerLeave: () => {
      clearTimeout(timer.current);
      if (lease.current !== null) timer.current = setTimeout(stop, RELEASE_DELAY_MS);
    },
    onPointerDown: start,
  };
}
