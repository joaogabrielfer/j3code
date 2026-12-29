import { useSyncExternalStore } from "react";

const ARCHIVE_ANIMATION_MS = 180;
const ARCHIVE_PULSE_MS = 460;

interface ArchiveAnimationState {
  readonly archivingKeys: ReadonlySet<string>;
  readonly minimizingChatKey: string | null;
  readonly shelfPulseCount: number;
  readonly shelfPulsing: boolean;
}

let state: ArchiveAnimationState = {
  archivingKeys: new Set(),
  minimizingChatKey: null,
  shelfPulseCount: 0,
  shelfPulsing: false,
};

let pulseTimer: ReturnType<typeof setTimeout> | null = null;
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

export function triggerArchiveShelfPulse() {
  if (prefersReducedMotion()) return;
  if (pulseTimer !== null) clearTimeout(pulseTimer);
  state = { ...state, shelfPulseCount: state.shelfPulseCount + 1, shelfPulsing: true };
  emit();
  pulseTimer = setTimeout(() => {
    pulseTimer = null;
    state = { ...state, shelfPulsing: false };
    emit();
  }, ARCHIVE_PULSE_MS);
}

/**
 * Plays a crisp, restrained exit animation before archiving a thread:
 * - In the sidebar: the row smoothly collapses in height and fades out while neighbors glide up.
 * - If the archived thread is the open chat: the chat pane dissolves quietly without diagonal jump.
 * - Pulses the Archived shelf footer to acknowledge receipt.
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
    ...state,
    archivingKeys: nextKeys,
    minimizingChatKey: isActiveChat ? threadKey : state.minimizingChatKey,
  };
  emit();
  triggerArchiveShelfPulse();

  await new Promise<void>((resolve) => {
    window.setTimeout(resolve, ARCHIVE_ANIMATION_MS);
  });

  return () => {
    const cleaned = new Set(state.archivingKeys);
    cleaned.delete(threadKey);
    state = {
      ...state,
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

export function useIsArchiveShelfPulsing(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => state.shelfPulsing,
    () => false,
  );
}
