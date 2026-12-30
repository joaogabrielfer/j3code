import {
  DEFAULT_J3_DELEGATION_POLICY,
  type J3DelegationPolicy,
  type J3WorkspaceSnapshot,
} from "@t3tools/contracts";
import { useEffect } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";

import { toastManager } from "../components/ui/toast";
import { j3Api } from "./j3Api";

export type J3Lens = "projects" | "needs" | "working" | "bots" | "flat";
export type J3SidebarSection = "bots" | "rooms" | "daemons" | "scratch" | "dormant" | "expired";

const EMPTY: J3WorkspaceSnapshot = { bots: [], rooms: [], policies: [], inbox: [], activity: [] };
const IDLE_REFRESH_MS = 20_000;
const BUSY_REFRESH_MS = 1_500;

/** Artifacts, tasks and pins belong to the chat they were made in. */
export const threadChannelId = (threadId: string) => `thread_${threadId}`;
export const boardIdOf = (channelId: string) => `board_${channelId}`;
export const memoryTreeOf = (channelId: string) => `mem_${channelId}`;

export function getMutedThreadIds(policies: J3WorkspaceSnapshot["policies"]): ReadonlySet<string> {
  const muted = new Set<string>();
  for (const entry of policies) {
    try {
      const parsed = JSON.parse(entry.policyJson) as { readonly muted?: unknown };
      if (parsed.muted === true) muted.add(entry.threadId);
    } catch {
      // ignore malformed policy JSON
    }
  }
  return muted;
}

export type J3ThreadDetailsTab = "details" | "agent";

interface J3UiState {
  /** A view that filters the list. Without one the sidebar's folder setting decides. */
  readonly lensFilter: "needs" | "working" | "bots" | null;
  /** The unsent chat the user opened as a bot. */
  readonly draftBotId: string | null;
  readonly closed: Partial<Record<J3SidebarSection, true>>;
  readonly archivedOpen: boolean;
  readonly threadDetailsTab: J3ThreadDetailsTab;
  readonly expandedSubagentParents: Partial<Record<string, true>>;
  readonly setLensFilter: (lens: J3UiState["lensFilter"]) => void;
  readonly setDraftBot: (threadId: string | null) => void;
  readonly toggleSection: (section: J3SidebarSection) => void;
  readonly setThreadDetailsTab: (tab: J3ThreadDetailsTab) => void;
  readonly toggleSubagentParent: (threadKey: string) => void;
}

export const useJ3Ui = create<J3UiState>()(
  persist(
    (set) => ({
      lensFilter: null,
      draftBotId: null,
      closed: { dormant: true, expired: true },
      archivedOpen: false,
      threadDetailsTab: "details",
      expandedSubagentParents: {},
      setLensFilter: (lensFilter) => set({ lensFilter }),
      setDraftBot: (draftBotId) => set({ draftBotId }),
      toggleSection: (section) =>
        set(({ closed }) => {
          const { [section]: wasClosed, ...rest } = closed;
          return { closed: wasClosed ? rest : { ...rest, [section]: true } };
        }),
      setThreadDetailsTab: (threadDetailsTab) => set({ threadDetailsTab }),
      toggleSubagentParent: (threadKey) =>
        set(({ expandedSubagentParents }) => {
          const { [threadKey]: wasOpen, ...rest } = expandedSubagentParents;
          return {
            expandedSubagentParents: wasOpen ? rest : { ...rest, [threadKey]: true },
          };
        }),
    }),
    { name: "j3:ui" },
  ),
);

interface J3WorkspaceState {
  readonly workspace: J3WorkspaceSnapshot;
  readonly status: "loading" | "ready" | "unavailable";
  readonly refresh: () => Promise<void>;
}

let inFlight: Promise<void> | null = null;

function reconcileSlice<T>(prev: T, next: T): { value: T; changed: boolean } {
  if (Object.is(prev, next)) return { value: prev, changed: false };
  if (JSON.stringify(prev) === JSON.stringify(next)) return { value: prev, changed: false };
  return { value: next, changed: true };
}

/**
 * Preserves reference identity for every unchanged top-level workspace slice so
 * polling updates only wake selectors whose data actually changed.
 */
function reconcileWorkspace(
  prev: J3WorkspaceSnapshot,
  next: J3WorkspaceSnapshot,
): { workspace: J3WorkspaceSnapshot; changed: boolean } {
  const bots = reconcileSlice(prev.bots, next.bots);
  const rooms = reconcileSlice(prev.rooms, next.rooms);
  const subagentRooms = reconcileSlice(prev.subagentRooms, next.subagentRooms);
  const subagentProfiles = reconcileSlice(prev.subagentProfiles, next.subagentProfiles);
  const policies = reconcileSlice(prev.policies, next.policies);
  const inbox = reconcileSlice(prev.inbox, next.inbox);
  const activity = reconcileSlice(prev.activity, next.activity);
  const userHandle = reconcileSlice(prev.userHandle, next.userHandle);
  const dmBufferCounts = reconcileSlice(prev.dmBufferCounts, next.dmBufferCounts);
  const defaultPermissions = reconcileSlice(prev.defaultPermissions, next.defaultPermissions);
  const defaultDelegationPolicy = reconcileSlice(
    prev.defaultDelegationPolicy,
    next.defaultDelegationPolicy,
  );
  const changed =
    bots.changed ||
    rooms.changed ||
    subagentRooms.changed ||
    subagentProfiles.changed ||
    policies.changed ||
    inbox.changed ||
    activity.changed ||
    userHandle.changed ||
    dmBufferCounts.changed ||
    defaultPermissions.changed ||
    defaultDelegationPolicy.changed;
  if (!changed) return { workspace: prev, changed: false };
  return {
    changed: true,
    workspace: {
      bots: bots.value,
      rooms: rooms.value,
      ...(subagentRooms.value !== undefined ? { subagentRooms: subagentRooms.value } : {}),
      ...(subagentProfiles.value !== undefined ? { subagentProfiles: subagentProfiles.value } : {}),
      policies: policies.value,
      inbox: inbox.value,
      activity: activity.value,
      ...(userHandle.value !== undefined ? { userHandle: userHandle.value } : {}),
      ...(dmBufferCounts.value !== undefined ? { dmBufferCounts: dmBufferCounts.value } : {}),
      ...(defaultPermissions.value !== undefined
        ? { defaultPermissions: defaultPermissions.value }
        : {}),
      ...(defaultDelegationPolicy.value !== undefined
        ? { defaultDelegationPolicy: defaultDelegationPolicy.value }
        : {}),
    },
  };
}

export const useJ3Workspace = create<J3WorkspaceState>()((set, get) => ({
  workspace: EMPTY,
  status: "loading",
  refresh: () => {
    inFlight ??= j3Api
      .workspace()
      .then((incoming) => {
        const current = get();
        const { workspace, changed } = reconcileWorkspace(current.workspace, incoming);
        if (changed || current.status !== "ready") set({ workspace, status: "ready" });
      })
      .catch(() => set({ status: "unavailable" }))
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  },
}));

/** Keeps the snapshot fresh while the window shows; faster while a room waits on a bot. */
export function useJ3WorkspaceSync() {
  const busy = useJ3Workspace(
    (state) =>
      state.workspace.rooms.some((room) => room.thinkingBotIds.length > 0) ||
      (state.workspace.subagentRooms?.some((room) => room.thinkingBotIds.length > 0) ?? false),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the J3 workspace, which has no push channel, while the window is visible
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) void useJ3Workspace.getState().refresh();
    };
    refresh();
    const timer = window.setInterval(refresh, busy ? BUSY_REFRESH_MS : IDLE_REFRESH_MS);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [busy]);
}

export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Runs a change, refreshes the snapshot, and says so when it fails. */
export async function runJ3<T>(title: string, action: () => Promise<T>): Promise<T | null> {
  try {
    const result = await action();
    await useJ3Workspace.getState().refresh();
    return result;
  } catch (error) {
    toastManager.add({ type: "error", title, description: errorText(error) });
    return null;
  }
}

export function parsePolicy(raw: string | undefined): J3DelegationPolicy | null {
  if (raw === undefined) return null;
  try {
    return { ...DEFAULT_J3_DELEGATION_POLICY, ...(JSON.parse(raw) as Partial<J3DelegationPolicy>) };
  } catch {
    return null;
  }
}
