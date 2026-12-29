import { useEffect, useState } from "react";

import { useStableCallback } from "../hooks/useStableCallback";
import { errorText } from "./j3Store";

const REFRESH_MS = 5_000;
const CACHE_MAX_ENTRIES = 200;

interface CacheEntry {
  readonly data: unknown;
  readonly fetchedAt: number;
}

const queryCache = new Map<string, CacheEntry>();

function readCached<T>(key: string): { readonly data: T; readonly fetchedAt: number } | null {
  const hit = queryCache.get(key);
  if (!hit) return null;
  // Promote hit to most-recently-used so frequently visited chats stay warm.
  queryCache.delete(key);
  queryCache.set(key, hit);
  return { data: hit.data as T, fetchedAt: hit.fetchedAt };
}

function writeCached(key: string, data: unknown): void {
  if (queryCache.has(key)) queryCache.delete(key);
  else if (queryCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = queryCache.keys().next().value;
    if (oldest !== undefined) queryCache.delete(oldest);
  }
  queryCache.set(key, { data, fetchedAt: Date.now() });
}

/**
 * Reads one J3 resource and keeps it fresh while `visible`, since agents change it too.
 * Uses a lightweight module-level SWR cache so switching between chats/rooms paints immediately
 * with zero loading flash and avoids burst HTTP refetches on rapid navigation.
 */
export function useJ3Query<T>(
  key: string,
  load: () => Promise<T>,
  options: { readonly visible: boolean; readonly everyMs?: number },
) {
  const { visible, everyMs = REFRESH_MS } = options;
  const cached = readCached<T>(key);
  const [state, setState] = useState<{
    readonly key: string;
    readonly data: T | null;
    readonly error: string | null;
  }>(() => ({ key, data: cached?.data ?? null, error: null }));

  const reload = useStableCallback(async () => {
    try {
      const data = await load();
      writeCached(key, data);
      setState((current) =>
        current.key === key &&
        current.error === null &&
        (Object.is(current.data, data) || JSON.stringify(current.data) === JSON.stringify(data))
          ? current
          : { key, data, error: null },
      );
    } catch (error) {
      setState((current) => ({
        key,
        data: current.key === key ? current.data : (readCached<T>(key)?.data ?? null),
        error: errorText(error),
      }));
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the J3 server, which has no push channel, while the pane shows
  useEffect(() => {
    if (!visible) return;
    const hit = readCached<T>(key);
    const isFresh = hit !== null && Date.now() - hit.fetchedAt < everyMs;
    let initialTimer: number | null = null;
    if (!isFresh) {
      // Short 40ms coalesce avoids burst fetches while rapidly clicking through threads.
      initialTimer = window.setTimeout(
        () => {
          if (!document.hidden) void reload();
        },
        hit ? 40 : 0,
      );
    }
    const timer = window.setInterval(() => {
      if (!document.hidden) void reload();
    }, everyMs);
    return () => {
      if (initialTimer !== null) window.clearTimeout(initialTimer);
      window.clearInterval(timer);
    };
  }, [everyMs, key, reload, visible]);

  const current = state.key === key ? state : { data: cached?.data ?? null, error: null };
  return {
    data: current.data,
    error: current.error,
    loading: current.data === null && current.error === null,
    reload,
  };
}
