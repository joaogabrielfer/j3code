/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { ThreadId, type J3Graph, type J3GraphRun } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState, type ReactNode } from "react";

import {
  CheckIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  HistoryIcon,
  InboxIcon,
  MessageSquareIcon,
  RobotIcon,
  ShieldQuestionIcon,
  XIcon,
} from "~/classicIcons";
import { RelativeTime } from "../components/RelativeTime";
import { Button } from "../components/ui/button";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { isElectron } from "../env";
import { cn } from "../lib/utils";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { useRightPanelStore } from "../rightPanelStore";
import { resolveThreadLastVisitedAt } from "../components/Sidebar.logic";
import { useQuietThreadShells } from "../state/entities";
import { usePrimaryEnvironmentId } from "../state/environments";
import { buildThreadRouteParams } from "../threadRoutes";
import { useUiStateStore } from "../uiStateStore";
import { j3Api } from "./j3Api";
import { getMutedThreadIds, runJ3, threadChannelId, useJ3Workspace } from "./j3Store";
import { BotAvatar } from "./room/BotAvatar";
import { isRoomWorkerThread } from "./sidebarTree";
import { useBotName } from "./useBots";
import { useJ3Query } from "./useJ3Query";

interface ParsedApprovalRef {
  readonly graphId: string;
  readonly runId: string;
  readonly nodeId: string;
}

function parseApprovalRef(text: string): ParsedApprovalRef | null {
  const match = text.match(/flow:([^?\s]+)\?run=([^&\s]+)&node=([^\s)\]]+)/);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  return { graphId: match[1], runId: match[2], nodeId: match[3] };
}

interface FormattedInboxCard {
  readonly title: string;
  readonly body: string | null;
  readonly source: string | null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function formatInboxCard(
  item: { readonly agentId: string; readonly summary: string },
  sender: string,
): FormattedInboxCard {
  let text = item.summary.replace(/\s*\[?flow:[^\s\]]+\]?/g, "").trim();
  let source: string | null = null;

  const roomMatch = text.match(/\bin #([a-z0-9_-]+)\b/i);
  if (roomMatch?.[1]) {
    source = `#${roomMatch[1]}`;
  }

  if (/^Approval requested:\s*/i.test(text)) {
    source = source ?? "Approval";
    text = text.replace(/^Approval requested:\s*/i, "").trim();
    const detailMatch = text.match(/^(.+?)\s*\(([^()]+)\)$/);
    if (detailMatch?.[1] && detailMatch[2] && detailMatch[1].length <= 80) {
      return { title: detailMatch[1].trim(), body: detailMatch[2].trim(), source };
    }
  } else {
    const pingMatch = text.match(/^@?[^\s:]+\s+pinged\s+@\S+\s+in\s+#([a-z0-9_-]+):\s*(.*)$/i);
    if (pingMatch?.[1]) {
      source = `#${pingMatch[1]}`;
      text = (pingMatch[2] ?? "").trim();
    } else if (item.agentId === "routine") {
      source = "Routine";
    }
  }

  const senderPrefix = new RegExp(`^@?${escapeRegExp(sender)}(?:\\s*:\\s*|\\s+)`, "i");
  if (senderPrefix.test(text)) {
    text = text.replace(senderPrefix, "").trim();
  }

  if (text.length === 0) {
    return {
      title: source === "Approval" ? "Approval requested" : `Update from @${sender}`,
      body: null,
      source,
    };
  }

  const colonIdx = text.indexOf(": ");
  if (colonIdx > 0 && colonIdx < 80) {
    const candidateTitle = text.slice(0, colonIdx).trim();
    const candidateBody = text.slice(colonIdx + 2).trim();
    if (candidateTitle.length > 0 && candidateBody.length > 0) {
      return { title: candidateTitle, body: candidateBody, source };
    }
  }

  if (text.length <= 72 && !text.includes("\n")) {
    return { title: text, body: null, source };
  }

  return {
    title:
      source === "Approval"
        ? "Approval requested"
        : source?.startsWith("#")
          ? "Mentioned you"
          : source === "Routine"
            ? "Routine update"
            : "New message",
    body: text,
    source,
  };
}

interface PendingApprovalEntry {
  readonly graph: J3Graph;
  readonly run: J3GraphRun;
  readonly nodeId: string;
  readonly nodeLabel: string;
  readonly prompt: string;
}

interface ActiveFleetGroup {
  readonly root: EnvironmentThreadShell;
  readonly rootStatus: string;
  readonly children: ReadonlyArray<{
    readonly thread: EnvironmentThreadShell;
    readonly status: string;
  }>;
}

const ATTENTION_STATUSES = new Set(["approval", "input", "request", "failed", "limited"]);
const WORKING_STATUSES = new Set(["working", "preparing", "waiting"]);
const SWIPE_DISMISS_THRESHOLD = 72;
const SWIPE_MAX_OFFSET = 128;

function SwipeableInboxCard(props: {
  readonly swipeEnabled: boolean;
  readonly onDismiss: () => void;
  readonly children: ReactNode;
}) {
  const { swipeEnabled, onDismiss, children } = props;
  const [offsetX, setOffsetX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const gestureRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    locked: boolean;
  } | null>(null);

  if (!swipeEnabled) {
    return (
      <li className="flex items-start gap-3 rounded-xl border border-border/80 bg-card/80 p-3.5 shadow-xs transition-colors hover:border-border hover:bg-card">
        {children}
      </li>
    );
  }

  const pastThreshold = -offsetX > SWIPE_DISMISS_THRESHOLD;

  return (
    <li className="relative overflow-hidden rounded-xl">
      <div
        aria-hidden
        className={cn(
          "absolute inset-0 flex items-center justify-end rounded-xl px-4 transition-colors duration-150",
          pastThreshold ? "bg-destructive/15 text-destructive" : "bg-muted text-muted-foreground",
        )}
      >
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
          <CheckIcon className="size-4" />
          Dismiss
        </span>
      </div>
      <div
        className={cn(
          "relative flex touch-pan-y items-start gap-3 rounded-xl border border-border/80 bg-card p-3.5 shadow-xs select-none",
          !dragging && "transition-transform duration-200 ease-out motion-reduce:transition-none",
        )}
        style={offsetX !== 0 ? { transform: `translateX(${offsetX}px)` } : undefined}
        onPointerDown={(event) => {
          if (event.button !== 0 && event.pointerType === "mouse") return;
          const target = event.target;
          if (target instanceof Element && target.closest("button, a, input, textarea, select")) {
            return;
          }
          gestureRef.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            locked: false,
          };
        }}
        onPointerMove={(event) => {
          const gesture = gestureRef.current;
          if (!gesture || gesture.pointerId !== event.pointerId) return;
          const dx = event.clientX - gesture.startX;
          const dy = event.clientY - gesture.startY;
          if (!gesture.locked) {
            if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
            if (Math.abs(dx) <= Math.abs(dy) * 1.2 || dx > 0) {
              gestureRef.current = null;
              return;
            }
            gesture.locked = true;
            setDragging(true);
            event.currentTarget.setPointerCapture(event.pointerId);
          }
          const clamped = Math.max(-SWIPE_MAX_OFFSET, Math.min(0, dx));
          setOffsetX(clamped);
        }}
        onPointerUp={(event) => {
          const gesture = gestureRef.current;
          gestureRef.current = null;
          if (!gesture || gesture.pointerId !== event.pointerId) return;
          setDragging(false);
          const dx = event.clientX - gesture.startX;
          if (gesture.locked && -dx > SWIPE_DISMISS_THRESHOLD) {
            setOffsetX(-SWIPE_MAX_OFFSET);
            onDismiss();
            return;
          }
          setOffsetX(0);
        }}
        onPointerCancel={() => {
          gestureRef.current = null;
          setDragging(false);
          setOffsetX(0);
        }}
      >
        {children}
      </div>
    </li>
  );
}

export function InboxView() {
  const { inbox, activity, rooms, bots, policies } = useJ3Workspace((state) => state.workspace);
  const threads = useQuietThreadShells();
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const mutedThreadIds = getMutedThreadIds(policies);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const botName = useBotName();
  const navigate = useNavigate();
  const isCompactLayout = useMediaQuery("max-lg");
  const [mobileTab, setMobileTab] = useState<"needs" | "live" | "activity">("needs");
  const [activityOpen, setActivityOpen] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const approvalsQuery = useJ3Query(
    "inbox:pending-approvals",
    async (): Promise<ReadonlyArray<PendingApprovalEntry>> => {
      const graphs = await j3Api.listGraphs();
      const runsPerGraph = await Promise.all(
        graphs.map(async (graph) => ({
          graph,
          runs: await j3Api.listGraphRuns(graph.id, 5).catch(() => []),
        })),
      );
      const pending: PendingApprovalEntry[] = [];
      for (const { graph, runs } of runsPerGraph) {
        for (const run of runs) {
          if (run.status !== "waiting_approval") continue;
          for (const [nodeId, state] of Object.entries(run.nodeStates)) {
            if (state.status !== "waiting_approval") continue;
            const node = graph.nodes.find((candidate) => candidate.id === nodeId);
            const prompt =
              typeof node?.config?.prompt === "string"
                ? node.config.prompt
                : typeof node?.config?.title === "string"
                  ? node.config.title
                  : (node?.label ?? "Approval required");
            pending.push({
              graph,
              run,
              nodeId,
              nodeLabel: node?.label ?? nodeId,
              prompt,
            });
          }
        }
      }
      return pending;
    },
    { visible: true, everyMs: 4_000 },
  );

  const pendingApprovals = approvalsQuery.data ?? [];
  const handledApprovalKeys = new Set(
    pendingApprovals.map((entry) => `${entry.run.id}:${entry.nodeId}`),
  );

  const liveThreads = threads.filter(
    (thread) => thread.archivedAt === null && thread.deletedAt === null,
  );
  const threadById = new Map(liveThreads.map((thread) => [String(thread.id), thread]));
  const botById = new Map(bots.map((bot) => [bot.id, bot]));

  // Agents/chats currently waiting on user input, tool approval, plan review, or errors.
  const agentsNeedingYou = liveThreads.flatMap((thread) => {
    const status = resolveThreadListRowStatus({ ...thread, lastVisitedAt: undefined });
    const planReady =
      status === "ready" && thread.interactionMode === "plan" && thread.hasActionableProposedPlan;
    if (!ATTENTION_STATUSES.has(status) && !planReady) return [];
    const reason =
      status === "approval"
        ? "Tool approval requested"
        : status === "input" || status === "request"
          ? "Waiting for your answer"
          : status === "failed"
            ? "Turn failed"
            : status === "limited"
              ? "Usage limited"
              : "Plan ready for review";
    return [{ thread, status, reason }];
  });

  // Build live parent -> active subagent topology graph for the Live Fleet pane.
  const workingEntries = liveThreads.flatMap((thread) => {
    if (isRoomWorkerThread(thread)) return [];
    const status = resolveThreadListRowStatus({ ...thread, lastVisitedAt: undefined });
    return WORKING_STATUSES.has(status) ? [{ thread, status }] : [];
  });
  const activeChildrenByRoot = new Map<
    string,
    Array<{ readonly thread: EnvironmentThreadShell; readonly status: string }>
  >();
  const activeRootIds = new Set<string>();

  const resolveRootId = (thread: EnvironmentThreadShell): string => {
    let cursor = thread;
    const seen = new Set<string>([String(cursor.id)]);
    while (true) {
      const parentId =
        cursor.forkedFrom?.type === "run"
          ? String(cursor.forkedFrom.threadId)
          : cursor.lineage.parentThreadId
            ? String(cursor.lineage.parentThreadId)
            : null;
      if (!parentId || seen.has(parentId)) break;
      const parent = threadById.get(parentId);
      if (!parent) break;
      seen.add(parentId);
      cursor = parent;
    }
    return String(cursor.id);
  };

  for (const entry of workingEntries) {
    const entryId = String(entry.thread.id);
    const rootId = resolveRootId(entry.thread);
    activeRootIds.add(rootId);
    if (rootId !== entryId) {
      const bucket = activeChildrenByRoot.get(rootId);
      if (bucket) bucket.push(entry);
      else activeChildrenByRoot.set(rootId, [entry]);
    }
  }

  const fleetGroups: ActiveFleetGroup[] = [];
  for (const rootId of activeRootIds) {
    const root = threadById.get(rootId);
    if (!root) continue;
    const rootStatus = resolveThreadListRowStatus({ ...root, lastVisitedAt: undefined });
    fleetGroups.push({
      root,
      rootStatus,
      children: activeChildrenByRoot.get(rootId) ?? [],
    });
  }
  const activeRooms = rooms.filter((room) => room.thinkingBotIds.length > 0);
  const totalWorkingCount = workingEntries.length + activeRooms.length;

  // Unread unmuted DM replies behave like pings in Inbox (excluding room workers, subagents & attention items already listed).
  const attentionThreadIds = new Set(agentsNeedingYou.map((entry) => String(entry.thread.id)));
  const unreadDmThreads = liveThreads.filter((thread) => {
    if (isRoomWorkerThread(thread)) return false;
    if (thread.lineage.relationshipToParent === "subagent") return false;
    if (mutedThreadIds.has(String(thread.id))) return false;
    if (attentionThreadIds.has(String(thread.id))) return false;
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const lastVisitedAt = resolveThreadLastVisitedAt(
      thread.lastVisitedAt,
      localLastVisitedAtById[key],
    );
    return hasUnseenCompletion({ ...thread, lastVisitedAt });
  });

  // Active rooms that explicitly mentioned the user (archived rooms never resurface).
  const mentionedRooms = rooms.filter(
    (room) => !room.channel.archivedAt && (room.mentionCount ?? 0) > 0,
  );

  const openThread = (thread: EnvironmentThreadShell) => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
    });
  };

  const openTarget = (channelId: string | null, openGraphs = false) => {
    if (channelId === null) return;
    const thread = threads.find((candidate) => threadChannelId(candidate.id) === channelId);
    if (thread) {
      const ref = scopeThreadRef(thread.environmentId, thread.id);
      if (openGraphs) useRightPanelStore.getState().openJ3Plugin(ref, "graphs");
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(ref),
      });
      return;
    }
    if (openGraphs && primaryEnvironmentId !== null) {
      useRightPanelStore
        .getState()
        .openJ3Plugin(
          { environmentId: primaryEnvironmentId, threadId: ThreadId.make(`room:${channelId}`) },
          "graphs",
        );
    }
    void navigate({ to: "/rooms/$channelId", params: { channelId } });
  };

  const openApprovalInGraphs = (entry: PendingApprovalEntry) => {
    if (entry.graph.agentId && primaryEnvironmentId !== null) {
      const ref = scopeThreadRef(primaryEnvironmentId, ThreadId.make(entry.graph.agentId));
      useRightPanelStore.getState().openJ3Plugin(ref, "graphs");
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(ref),
      });
      return;
    }
    const fallbackChannelId =
      (entry.graph.agentId ? threadChannelId(entry.graph.agentId) : null) ??
      (threads[0] ? threadChannelId(threads[0].id) : null);
    if (fallbackChannelId) openTarget(fallbackChannelId, true);
  };

  const decideApproval = async (
    runId: string,
    nodeId: string,
    decision: "approve" | "reject",
    matchingInboxIds: ReadonlyArray<string>,
  ) => {
    const key = `${runId}:${nodeId}`;
    setBusyKey(key);
    try {
      await runJ3("Could not resolve approval", () =>
        j3Api.resolveGraphApproval(runId, { nodeId, decision }),
      );
      for (const inboxId of matchingInboxIds) {
        await j3Api.setInboxStatus(inboxId, "resolved").catch(() => undefined);
      }
      await useJ3Workspace.getState().refresh();
      await approvalsQuery.reload();
    } finally {
      setBusyKey(null);
    }
  };

  const resolveInbox = (id: string) =>
    void runJ3("Could not clear item", () => j3Api.setInboxStatus(id, "resolved"));

  const resolveAll = () => {
    for (const item of inbox) {
      void runJ3("Could not clear item", () => j3Api.setInboxStatus(item.id, "resolved"));
    }
  };

  const regularInbox = inbox.filter((item) => {
    const parsed = parseApprovalRef(item.summary);
    if (parsed && handledApprovalKeys.has(`${parsed.runId}:${parsed.nodeId}`)) return false;
    return true;
  });

  const totalActionable =
    pendingApprovals.length +
    agentsNeedingYou.length +
    unreadDmThreads.length +
    regularInbox.length +
    mentionedRooms.length;
  const actionButtonSize = isCompactLayout ? "sm-touch" : "xs";

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader
          electron={isElectron}
          reserveNativeControls={isElectron}
          className="gap-2 sm:gap-3"
        >
          <InboxIcon className="size-4 shrink-0 text-muted-foreground" />
          <h1 className="min-w-0 truncate text-sm font-medium">Inbox</h1>
          {totalActionable > 0 ? (
            <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-2xs font-semibold text-primary-foreground tabular-nums">
              {totalActionable}
            </span>
          ) : null}
          {totalWorkingCount > 0 ? (
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-info/15 px-2 py-0.5 text-2xs font-medium text-info-foreground tabular-nums">
              <span aria-hidden className="size-1.5 rounded-full bg-info-foreground" />
              <span>
                {totalWorkingCount}
                <span className="hidden sm:inline"> working</span>
              </span>
            </span>
          ) : null}

          {/* Right header controls: clear pings + desktop collapsible Activity side drawer */}
          <div className="ms-auto flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
            {regularInbox.length > 1 && (!isCompactLayout || mobileTab === "needs") ? (
              <Button size="xs" variant="ghost-muted" onClick={resolveAll}>
                Clear<span className="hidden sm:inline"> pings</span>
              </Button>
            ) : null}
            <div className="hidden lg:flex">
              <Button
                size="xs"
                variant={activityOpen ? "secondary" : "outline"}
                aria-expanded={activityOpen}
                aria-controls="j3-inbox-activity-drawer"
                onClick={() => setActivityOpen((prev) => !prev)}
              >
                <HistoryIcon className="size-3.5" />
                Activity
                {activity.length > 0 ? (
                  <span className="text-2xs opacity-70 tabular-nums">{activity.length}</span>
                ) : null}
                <ChevronDownIcon
                  className={cn(
                    "size-3 transition-transform duration-150",
                    activityOpen && "rotate-180",
                  )}
                />
              </Button>
            </div>
          </div>
        </WorkspacePageHeader>

        {/* Mobile (< lg) iOS-style 3-way Liquid Glass segmented control */}
        <div className="shrink-0 border-b border-border/60 bg-background/85 px-3 py-2 backdrop-blur-md lg:hidden">
          <div
            role="tablist"
            aria-label="Inbox sections"
            className="relative grid grid-cols-3 items-center rounded-xl bg-foreground/[0.06] p-1 ring-1 ring-inset ring-foreground/[0.07]"
          >
            <span
              aria-hidden
              className={cn(
                "pointer-events-none absolute top-1 bottom-1 left-1 w-[calc((100%-8px)/3)] rounded-lg bg-background/95 shadow-xs ring-1 ring-foreground/[0.08] transition-transform duration-200 ease-out motion-reduce:transition-none",
                mobileTab === "live" && "translate-x-full",
                mobileTab === "activity" && "translate-x-[200%]",
              )}
            />
            <button
              type="button"
              role="tab"
              aria-selected={mobileTab === "needs"}
              onClick={() => setMobileTab("needs")}
              className={cn(
                "relative z-10 flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium outline-none transition-colors",
                mobileTab === "needs"
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <span className="truncate">Needs you</span>
              {totalActionable > 0 ? (
                <span
                  className={cn(
                    "inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full px-1 text-2xs font-semibold tabular-nums",
                    mobileTab === "needs"
                      ? "bg-primary text-primary-foreground"
                      : "bg-foreground/[0.1] text-foreground/80",
                  )}
                >
                  {totalActionable}
                </span>
              ) : null}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mobileTab === "live"}
              onClick={() => setMobileTab("live")}
              className={cn(
                "relative z-10 flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium outline-none transition-colors",
                mobileTab === "live"
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <span className="truncate">Live</span>
              {totalWorkingCount > 0 ? (
                <span
                  className={cn(
                    "inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full px-1 text-2xs font-semibold tabular-nums",
                    mobileTab === "live"
                      ? "bg-info/20 text-info-foreground"
                      : "bg-foreground/[0.1] text-foreground/80",
                  )}
                >
                  {totalWorkingCount}
                </span>
              ) : null}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mobileTab === "activity"}
              onClick={() => setMobileTab("activity")}
              className={cn(
                "relative z-10 flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium outline-none transition-colors",
                mobileTab === "activity"
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <span className="truncate">Activity</span>
              {activity.length > 0 ? (
                <span className="inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full bg-foreground/[0.09] px-1 text-2xs font-medium text-muted-foreground tabular-nums">
                  {activity.length}
                </span>
              ) : null}
            </button>
          </div>
        </div>

        {/* Multi-pane body: Action Queue | Live Fleet Graph | Collapsible Activity Drawer */}
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          {/* Primary split workspace (tabbed on < lg, 2-pane split on >= lg) */}
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:grid lg:grid-cols-[minmax(0,1.35fr)_minmax(290px,0.9fr)] lg:divide-x lg:divide-border">
            {/* Pane 1: Action Queue (Needs You) */}
            <div
              className={cn(
                "scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto bg-background px-4 py-4 sm:px-5 sm:py-5 lg:block",
                mobileTab !== "needs" && "hidden lg:block",
              )}
            >
              <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
                {totalActionable === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-card/50 py-16 text-center">
                    <InboxIcon className="mb-3 size-8 text-muted-foreground/40" />
                    <p className="text-sm font-medium text-foreground">All caught up</p>
                    <p className="mt-1 max-w-xs text-xs text-muted-foreground">
                      Routine approvals, agents waiting on your input, room mentions, and alerts
                      surface here.
                    </p>
                  </div>
                ) : null}

                {/* 1. Routine / Graph Approvals */}
                {pendingApprovals.length > 0 ? (
                  <section className="flex flex-col gap-2.5">
                    <h2 className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                      Needs your approval · {pendingApprovals.length}
                    </h2>
                    <ul className="flex flex-col gap-2">
                      {pendingApprovals.map((entry) => {
                        const key = `${entry.run.id}:${entry.nodeId}`;
                        const isBusy = busyKey === key;
                        const matchingInboxIds = inbox
                          .filter((item) => {
                            const parsed = parseApprovalRef(item.summary);
                            return parsed?.runId === entry.run.id && parsed.nodeId === entry.nodeId;
                          })
                          .map((item) => item.id);
                        const cleanPrompt = entry.prompt
                          .replace(/^Approval requested:\s*/i, "")
                          .replace(/\s*\[?flow:[^\s\]]+\]?/g, "")
                          .trim();
                        return (
                          <li
                            key={key}
                            className="flex flex-col gap-2.5 rounded-xl border border-warning/40 bg-card/85 p-3.5 shadow-xs"
                          >
                            <div className="flex items-start gap-2.5">
                              <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-warning/15 text-warning-foreground">
                                <ShieldQuestionIcon className="size-4" />
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="truncate text-sm font-semibold text-foreground">
                                    {entry.nodeLabel}
                                  </span>
                                  <span className="rounded-md bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                                    {entry.graph.name}
                                  </span>
                                  <span className="rounded-md bg-warning/15 px-1.5 py-0.5 text-2xs font-medium text-warning-foreground">
                                    Approval
                                  </span>
                                  <span className="ms-auto shrink-0 text-2xs text-muted-foreground tabular-nums">
                                    <RelativeTime timestamp={entry.run.startedAt} />
                                  </span>
                                </div>
                                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                                  {cleanPrompt}
                                </p>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 ps-9">
                              <Button
                                size={actionButtonSize}
                                disabled={isBusy}
                                onClick={() =>
                                  void decideApproval(
                                    entry.run.id,
                                    entry.nodeId,
                                    "approve",
                                    matchingInboxIds,
                                  )
                                }
                              >
                                <CheckIcon className="size-3.5" />
                                Approve
                              </Button>
                              <Button
                                size={actionButtonSize}
                                variant="outline"
                                disabled={isBusy}
                                onClick={() =>
                                  void decideApproval(
                                    entry.run.id,
                                    entry.nodeId,
                                    "reject",
                                    matchingInboxIds,
                                  )
                                }
                              >
                                <XIcon className="size-3.5" />
                                Reject
                              </Button>
                              <Button
                                size={actionButtonSize}
                                variant="ghost-muted"
                                className="ms-auto"
                                onClick={() => openApprovalInGraphs(entry)}
                              >
                                <GitBranchIcon className="size-3.5" />
                                Open graph
                              </Button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ) : null}

                {/* 2. Agents waiting on you */}
                {agentsNeedingYou.length > 0 ? (
                  <section className="flex flex-col gap-2.5">
                    <h2 className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                      Agents needing you · {agentsNeedingYou.length}
                    </h2>
                    <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {agentsNeedingYou.map(({ thread, status, reason }) => (
                        <li key={`${thread.environmentId}:${thread.id}`}>
                          <button
                            type="button"
                            onClick={() => openThread(thread)}
                            className="flex w-full cursor-pointer items-start gap-2.5 rounded-xl border border-border/65 bg-card/55 p-3 text-left transition-colors hover:border-border hover:bg-card/85"
                          >
                            <span
                              className={cn(
                                "mt-1 size-2 shrink-0 rounded-full",
                                status === "failed" ? "bg-destructive" : "bg-warning",
                              )}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-baseline justify-between gap-2">
                                <span className="truncate text-sm font-medium text-foreground">
                                  {botById.get(String(thread.id))?.name ?? thread.title}
                                </span>
                                <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                                  <RelativeTime timestamp={thread.updatedAt} />
                                </span>
                              </div>
                              <p className="mt-0.5 text-xs text-muted-foreground">{reason}</p>
                            </div>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}

                {/* 3. Unread DM replies */}
                {unreadDmThreads.length > 0 ? (
                  <section className="flex flex-col gap-2.5">
                    <h2 className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                      Unread DMs · {unreadDmThreads.length}
                    </h2>
                    <ul className="flex flex-col gap-1.5">
                      {unreadDmThreads.map((thread) => {
                        const bot = botById.get(String(thread.id));
                        const displayName = bot ? `@${bot.name}` : thread.title;
                        return (
                          <li key={`${thread.environmentId}:${thread.id}`}>
                            <button
                              type="button"
                              onClick={() => openThread(thread)}
                              className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl border border-border/75 bg-card/70 px-3.5 py-2.5 text-left transition-colors hover:border-border hover:bg-card"
                            >
                              <BotAvatar id={String(thread.id)} name={bot?.name ?? thread.title} />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-baseline justify-between gap-2">
                                  <span className="truncate text-sm font-medium text-foreground">
                                    {displayName}
                                  </span>
                                  <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                                    <RelativeTime timestamp={thread.updatedAt} />
                                  </span>
                                </div>
                                <p className="mt-0.5 text-xs text-muted-foreground">
                                  New reply waiting for you
                                </p>
                              </div>
                              <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-2xs font-semibold text-primary-foreground tabular-nums">
                                1
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ) : null}

                {/* 4. Room Mentions */}
                {mentionedRooms.length > 0 ? (
                  <section className="flex flex-col gap-2.5">
                    <h2 className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                      Room mentions · {mentionedRooms.length}
                    </h2>
                    <ul className="flex flex-col gap-1.5">
                      {mentionedRooms.map((room) => (
                        <li key={room.channel.id}>
                          <button
                            type="button"
                            onClick={() =>
                              void navigate({
                                to: "/rooms/$channelId",
                                params: { channelId: room.channel.id },
                              })
                            }
                            className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl border border-border/65 bg-card/55 px-3.5 py-2.5 text-left transition-colors hover:bg-card/85"
                          >
                            <MessageSquareIcon className="size-4 shrink-0 text-muted-foreground" />
                            <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                              #{room.channel.title}
                            </span>
                            <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-2xs font-semibold text-primary-foreground tabular-nums">
                              {room.mentionCount}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}

                {/* 4. Direct Pings & Routine Notification Nodes */}
                {regularInbox.length > 0 ? (
                  <section className="flex flex-col gap-2.5">
                    <h2 className="flex items-center justify-between gap-2 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                      <span>Pings &amp; routine alerts · {regularInbox.length}</span>
                      <span className="font-normal normal-case tracking-normal opacity-75 lg:hidden">
                        Swipe left to dismiss
                      </span>
                    </h2>
                    <ul className="flex flex-col gap-2">
                      {regularInbox.map((item) => {
                        const parsed = parseApprovalRef(item.summary);
                        const sender =
                          item.agentId === "routine" ? "routine" : botName(item.agentId);
                        const card = formatInboxCard(item, sender);
                        return (
                          <SwipeableInboxCard
                            key={item.id}
                            swipeEnabled={isCompactLayout}
                            onDismiss={() => resolveInbox(item.id)}
                          >
                            <BotAvatar id={item.agentId} name={sender} />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {item.agentId === "routine" && card.source === "Routine" ? null : (
                                  <span className="truncate text-xs font-medium text-muted-foreground">
                                    @{sender}
                                  </span>
                                )}
                                {card.source ? (
                                  <span
                                    className={cn(
                                      "inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-2xs font-medium",
                                      card.source === "Approval"
                                        ? "bg-warning/15 text-warning-foreground"
                                        : card.source === "Routine"
                                          ? "bg-info/15 text-info-foreground"
                                          : "bg-muted text-muted-foreground",
                                    )}
                                  >
                                    {card.source}
                                  </span>
                                ) : null}
                                <span className="ms-auto shrink-0 text-2xs text-muted-foreground tabular-nums">
                                  <RelativeTime timestamp={item.createdAt} />
                                </span>
                              </div>
                              <p className="mt-1 text-sm leading-snug font-semibold text-foreground">
                                {card.title}
                              </p>
                              {card.body ? (
                                <p className="mt-1 text-xs leading-relaxed break-words whitespace-pre-line text-muted-foreground">
                                  {card.body}
                                </p>
                              ) : null}
                              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                                {parsed ? (
                                  <>
                                    <Button
                                      size={actionButtonSize}
                                      disabled={busyKey === `${parsed.runId}:${parsed.nodeId}`}
                                      onClick={() =>
                                        void decideApproval(
                                          parsed.runId,
                                          parsed.nodeId,
                                          "approve",
                                          [item.id],
                                        )
                                      }
                                    >
                                      <CheckIcon className="size-3.5" />
                                      Approve
                                    </Button>
                                    <Button
                                      size={actionButtonSize}
                                      variant="outline"
                                      disabled={busyKey === `${parsed.runId}:${parsed.nodeId}`}
                                      onClick={() =>
                                        void decideApproval(parsed.runId, parsed.nodeId, "reject", [
                                          item.id,
                                        ])
                                      }
                                    >
                                      <XIcon className="size-3.5" />
                                      Reject
                                    </Button>
                                  </>
                                ) : null}
                                {item.channelId ? (
                                  <Button
                                    size={actionButtonSize}
                                    variant="ghost-muted"
                                    onClick={() => {
                                      resolveInbox(item.id);
                                      openTarget(item.channelId, Boolean(parsed));
                                    }}
                                  >
                                    <ExternalLinkIcon className="size-3.5" />
                                    {parsed ? "Open graph" : "Open chat"}
                                  </Button>
                                ) : null}
                                <Button
                                  size={actionButtonSize}
                                  variant="ghost-muted"
                                  className="ms-auto"
                                  onClick={() => resolveInbox(item.id)}
                                >
                                  <CheckIcon className="size-3.5" />
                                  Dismiss
                                </Button>
                              </div>
                            </div>
                          </SwipeableInboxCard>
                        );
                      })}
                    </ul>
                  </section>
                ) : null}
                <div
                  aria-hidden
                  className="h-[calc(env(safe-area-inset-bottom)+0px)] shrink-0 lg:hidden"
                />
              </div>
            </div>

            {/* Pane 2: Live Fleet Graph (Working Agents & Subagents) */}
            <aside
              className={cn(
                "scrollbar-gutter-both min-h-0 flex-1 flex-col gap-4 overflow-y-auto bg-muted/70 px-4 py-4 sm:px-5 sm:py-5 lg:flex dark:bg-card",
                mobileTab === "live" ? "flex" : "hidden lg:flex",
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="flex items-center gap-1.5 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                  <RobotIcon className="size-3.5" />
                  Live fleet
                </h2>
                <span className="text-2xs text-muted-foreground tabular-nums">
                  {totalWorkingCount > 0
                    ? `${totalWorkingCount} active`
                    : `${bots.length} bots idle`}
                </span>
              </div>

              {fleetGroups.length === 0 && activeRooms.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-background/90 px-4 py-12 text-center shadow-xs">
                  <RobotIcon className="mb-2.5 size-7 text-muted-foreground/45" />
                  <p className="text-xs font-medium text-foreground">All agents are idle</p>
                  <p className="mt-1 max-w-xs text-2xs text-muted-foreground">
                    Running agents, active subagent trees, and thinking room bots appear here live.
                  </p>
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  {fleetGroups.map((group) => {
                    const rootLabel = botById.get(String(group.root.id))?.name ?? group.root.title;
                    const rootWorking = WORKING_STATUSES.has(group.rootStatus);
                    return (
                      <div
                        key={`${group.root.environmentId}:${group.root.id}`}
                        className="rounded-xl border border-border/80 bg-background/90 p-3 shadow-xs"
                      >
                        <button
                          type="button"
                          onClick={() => openThread(group.root)}
                          className="flex w-full cursor-pointer items-center gap-2.5 text-left outline-none"
                        >
                          <span
                            className={cn(
                              "flex size-7 shrink-0 items-center justify-center rounded-lg border",
                              rootWorking
                                ? "border-info/45 bg-info/15 text-info-foreground"
                                : "border-border/70 bg-foreground/[0.05] text-muted-foreground",
                            )}
                          >
                            <RobotIcon className="size-3.5" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-xs font-semibold text-foreground">
                                {rootLabel}
                              </span>
                              <span
                                className={cn(
                                  "rounded-full px-1.5 py-px text-2xs font-medium",
                                  rootWorking
                                    ? "bg-info/15 text-info-foreground"
                                    : "bg-foreground/[0.06] text-muted-foreground",
                                )}
                              >
                                {group.rootStatus}
                              </span>
                            </div>
                            <p className="mt-0.5 text-2xs text-muted-foreground tabular-nums">
                              Updated <RelativeTime timestamp={group.root.updatedAt} />
                            </p>
                          </div>
                        </button>

                        {group.children.length > 0 ? (
                          <div className="mt-2.5 ms-3.5 border-s border-border/80 ps-3">
                            <ul className="flex flex-col gap-1.5">
                              {group.children.map(({ thread: child, status: childStatus }) => (
                                <li key={`${child.environmentId}:${child.id}`} className="relative">
                                  <span
                                    aria-hidden
                                    className="absolute top-3.5 -left-3 h-px w-2.5 bg-border/80"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => openThread(child)}
                                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg border border-border/55 bg-background/75 px-2.5 py-1.5 text-left transition-colors hover:border-border hover:bg-background"
                                  >
                                    <span
                                      aria-hidden
                                      className="size-2 shrink-0 rounded-full bg-info-foreground"
                                    />
                                    <span className="min-w-0 flex-1 truncate text-xs text-foreground/90">
                                      {child.title}
                                    </span>
                                    <span className="shrink-0 text-2xs text-info-foreground">
                                      {childStatus}
                                    </span>
                                  </button>
                                </li>
                              ))}
                            </ul>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}

                  {activeRooms.map((room) => (
                    <button
                      key={room.channel.id}
                      type="button"
                      onClick={() =>
                        void navigate({
                          to: "/rooms/$channelId",
                          params: { channelId: room.channel.id },
                        })
                      }
                      className="flex w-full cursor-pointer flex-col gap-1.5 rounded-xl border border-info/40 bg-background/90 p-3 text-left shadow-xs transition-colors hover:border-info/60 hover:bg-background"
                    >
                      <div className="flex items-center gap-2">
                        <MessageSquareIcon className="size-3.5 text-info-foreground" />
                        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
                          #{room.channel.title}
                        </span>
                        <span className="rounded-full bg-info/15 px-1.5 py-px text-2xs text-info-foreground">
                          {room.thinkingBotIds.length} thinking
                        </span>
                      </div>
                      <p className="truncate text-2xs text-muted-foreground">
                        {room.thinkingBotIds.map((id) => `@${botName(id)}`).join(", ")}
                      </p>
                    </button>
                  ))}
                </div>
              )}
              <div
                aria-hidden
                className="h-[calc(env(safe-area-inset-bottom)+0px)] shrink-0 lg:hidden"
              />
            </aside>

            {/* Mobile (< lg) inline Activity tab */}
            <section
              aria-label="Workspace activity log"
              className={cn(
                "scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto bg-background px-4 py-4 sm:px-5 lg:hidden",
                mobileTab !== "activity" && "hidden",
              )}
            >
              <div className="mx-auto flex w-full max-w-2xl flex-col gap-3">
                <h2 className="flex items-center gap-1.5 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                  <HistoryIcon className="size-3.5" />
                  Activity log · {activity.length}
                </h2>
                {activity.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-card/50 py-14 text-center">
                    <HistoryIcon className="mb-2.5 size-7 text-muted-foreground/40" />
                    <p className="text-sm font-medium text-foreground">No recent activity</p>
                    <p className="mt-1 max-w-xs text-xs text-muted-foreground">
                      Background workspace events appear here.
                    </p>
                  </div>
                ) : (
                  <ul className="flex flex-col gap-1.5">
                    {activity.map((event) => (
                      <li key={event.id}>
                        <button
                          type="button"
                          disabled={event.channelId === null}
                          onClick={() => openTarget(event.channelId)}
                          className="flex min-h-12 w-full cursor-pointer flex-col gap-1 rounded-xl border border-border/65 bg-card/65 px-3.5 py-2.5 text-left transition-colors hover:border-border hover:bg-card disabled:cursor-default disabled:hover:border-border/65 disabled:hover:bg-card/65"
                        >
                          <span className="text-xs leading-relaxed break-words text-foreground/90">
                            {event.summary}
                          </span>
                          <span className="text-2xs text-muted-foreground tabular-nums">
                            <RelativeTime timestamp={event.createdAt} />
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <div aria-hidden className="h-[calc(env(safe-area-inset-bottom)+0px)] shrink-0" />
              </div>
            </section>
          </div>

          {/* Desktop (>= lg) Collapsible Side Activity Drawer */}
          <aside
            id="j3-inbox-activity-drawer"
            aria-label="Workspace activity log"
            className={cn(
              "hidden shrink-0 flex-col overflow-hidden border-l border-border bg-card shadow-lg transition-[width,opacity] duration-200 ease-out motion-reduce:transition-none lg:flex",
              activityOpen ? "w-80 opacity-100 xl:w-96" : "w-0 border-l-0 opacity-0 shadow-none",
            )}
          >
            {activityOpen ? (
              <>
                <div className="flex shrink-0 items-center justify-between border-b border-border px-3.5 py-2.5">
                  <span className="flex items-center gap-1.5 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                    <HistoryIcon className="size-3.5" />
                    Activity log · {activity.length}
                  </span>
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label="Close activity log"
                    onClick={() => setActivityOpen(false)}
                  >
                    <XIcon className="size-3.5" />
                  </Button>
                </div>
                <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto p-2.5">
                  {activity.length === 0 ? (
                    <p className="px-2 py-8 text-center text-xs text-muted-foreground">
                      Background workspace events appear here.
                    </p>
                  ) : (
                    <ul className="flex flex-col gap-1">
                      {activity.map((event) => (
                        <li key={event.id}>
                          <button
                            type="button"
                            disabled={event.channelId === null}
                            onClick={() => openTarget(event.channelId)}
                            className="flex w-full cursor-pointer flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-fill-hover disabled:cursor-default disabled:hover:bg-transparent"
                          >
                            <span className="break-words text-foreground/85">{event.summary}</span>
                            <span className="text-2xs text-muted-foreground tabular-nums">
                              <RelativeTime timestamp={event.createdAt} />
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div
                    aria-hidden
                    className="h-[calc(env(safe-area-inset-bottom)+0px)] shrink-0 sm:hidden"
                  />
                </div>
              </>
            ) : null}
          </aside>
        </div>
      </div>
    </SidebarInset>
  );
}
