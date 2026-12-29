import { useSyncExternalStore } from "react";

const ARCHIVE_ANIMATION_MS = 210;

interface ArchiveAnimationState {
  readonly archivingKeys: ReadonlySet<string>;
  readonly minimizingChatKey: string | null;
}

let state: ArchiveAnimationState = {
  archivingKeys: new Set(),
  minimizingChatKey: null,
};

const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return true;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Plays a brief macOS-style exit animation before archiving a thread:
 * - In the sidebar: the row glides down and fades out smoothly.
 * - If the archived thread is the currently open chat: the chat pane minimizes toward the bottom-left.
 * Returns a cleanup callback to clear the animation flags once the archive mutation settles.
 */
export async function playArchiveAnimation(
  threadKey: string,
  isActiveChat: boolean,
): Promise<() => void> {
  if (prefersReducedMotion()) {
    return () => {};
  }

  const nextKeys = new Set(state.archivingKeys);
  nextKeys.add(threadKey);
  state = {
    archivingKeys: nextKeys,
    minimizingChatKey: isActiveChat ? threadKey : state.minimizingChatKey,
  };
  emit();

  await new Promise<void>((resolve) => {
    window.setTimeout(resolve, ARCHIVE_ANIMATION_MS);
  });

  return () => {
    const cleaned = new Set(state.archivingKeys);
    cleaned.delete(threadKey);
    state = {
      archivingKeys: cleaned,
      minimizingChatKey: state.minimizingChatKey === threadKey ? null : state.minimizingChatKey,
    };
    emit();
  };
}

export function useIsThreadArchiving(threadKey: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => state.archivingKeys.has(threadKey),
    () => false,
  );
}

export function useIsChatMinimizing(threadKey: string | null): boolean {
  return useSyncExternalStore(
    subscribe,
    () => threadKey !== null && state.minimizingChatKey === threadKey,
    () => false,
  );
}
