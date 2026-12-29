/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId, type J3Graph, type J3GraphRun } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import {
  CheckIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  HistoryIcon,
  InboxIcon,
  MessageSquareIcon,
  ShieldQuestionIcon,
  XIcon,
} from "~/classicIcons";
import { RelativeTime } from "../components/RelativeTime";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import { Button } from "../components/ui/button";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { isElectron } from "../env";
import { cn } from "../lib/utils";
import { useRightPanelStore } from "../rightPanelStore";
import { useQuietThreadShells } from "../state/entities";
import { usePrimaryEnvironmentId } from "../state/environments";
import { buildThreadRouteParams } from "../threadRoutes";
import { j3Api } from "./j3Api";
import { runJ3, threadChannelId, useJ3Workspace } from "./j3Store";
import { BotAvatar } from "./room/BotAvatar";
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

interface PendingApprovalEntry {
  readonly graph: J3Graph;
  readonly run: J3GraphRun;
  readonly nodeId: string;
  readonly nodeLabel: string;
  readonly prompt: string;
}

const ATTENTION_STATUSES = new Set(["approval", "input", "request", "failed", "limited"]);

export function InboxView() {
  const { inbox, activity, rooms } = useJ3Workspace((state) => state.workspace);
  const threads = useQuietThreadShells();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const botName = useBotName();
  const navigate = useNavigate();
  const [tab, setTab] = useState<"dashboard" | "activity">("dashboard");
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

  // Agents/chats currently waiting on user input, tool approval, plan review, or errors.
  const agentsNeedingYou = threads
    .filter((thread) => thread.archivedAt === null && thread.deletedAt === null)
    .flatMap((thread) => {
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

  // Rooms that explicitly mentioned the user.
  const mentionedRooms = rooms.filter((room) => (room.mentionCount ?? 0) > 0);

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
    pendingApprovals.length + agentsNeedingYou.length + regularInbox.length + mentionedRooms.length;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} reserveNativeControls={isElectron}>
          <InboxIcon className="size-4 shrink-0 text-muted-foreground" />
          <h1 className="min-w-0 truncate text-sm font-medium">Inbox</h1>
          {totalActionable > 0 ? (
            <span className="rounded-full bg-warning/15 px-2 py-0.5 text-2xs font-medium text-warning-foreground tabular-nums">
              {totalActionable}
            </span>
          ) : null}

          {/* Dashboard vs Activity log switcher */}
          <div className="ms-auto flex items-center gap-2 [-webkit-app-region:no-drag]">
            <div
              role="tablist"
              aria-label="Inbox views"
              className="grid grid-cols-2 items-center rounded-lg bg-foreground/[0.06] p-0.5 ring-1 ring-inset ring-foreground/[0.07]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab === "dashboard"}
                onClick={() => setTab("dashboard")}
                className={cn(
                  "flex h-6 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors",
                  tab === "dashboard"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <InboxIcon className="size-3.5" />
                Dashboard
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "activity"}
                onClick={() => setTab("activity")}
                className={cn(
                  "flex h-6 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors",
                  tab === "activity"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <HistoryIcon className="size-3.5" />
                Activity
                {activity.length > 0 ? (
                  <span className="text-2xs opacity-70 tabular-nums">{activity.length}</span>
                ) : null}
              </button>
            </div>
            {tab === "dashboard" && regularInbox.length > 1 ? (
              <Button size="xs" variant="ghost-muted" onClick={resolveAll}>
                Clear pings
              </Button>
            ) : null}
          </div>
        </WorkspacePageHeader>

        <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-6">
            {tab === "activity" ? (
              activity.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-20 text-center">
                  <HistoryIcon className="mb-3 size-8 text-muted-foreground/40" />
                  <p className="text-sm font-medium text-foreground">No recent activity</p>
                  <p className="mt-1 max-w-sm text-xs text-muted-foreground">
                    Background workspace events (artifacts, board edits, completed routines) are
                    logged here out of your main Inbox.
                  </p>
                </div>
              ) : (
                <section className="flex flex-col gap-2">
                  <h2 className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                    Workspace activity log
                  </h2>
                  <ul className="divide-y divide-border/40 rounded-xl border border-border/50 bg-card/30">
                    {activity.map((event) => (
                      <li key={event.id}>
                        <button
                          type="button"
                          disabled={event.channelId === null}
                          onClick={() => openTarget(event.channelId)}
                          className="flex w-full cursor-pointer items-baseline gap-3 px-3.5 py-2.5 text-left text-xs transition-colors hover:bg-fill-hover disabled:cursor-default disabled:hover:bg-transparent"
                        >
                          <span className="min-w-0 flex-1 break-words text-foreground/85">
                            {event.summary}
                          </span>
                          <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                            <RelativeTime timestamp={event.createdAt} />
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )
            ) : (
              <>
                {totalActionable === 0 ? (
                  <div className="flex flex-col items-center justify-center py-20 text-center">
                    <InboxIcon className="mb-3 size-8 text-muted-foreground/40" />
                    <p className="text-sm font-medium text-foreground">Nothing needs you</p>
                    <p className="mt-1 max-w-sm text-xs text-muted-foreground">
                      Routine approvals, agents waiting on your input, direct pings, and
                      notification nodes appear here.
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
                        return (
                          <li
                            key={key}
                            className="flex flex-col gap-2.5 rounded-xl border border-warning/35 bg-card/70 p-3.5"
                          >
                            <div className="flex items-start gap-2.5">
                              <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-warning/15 text-warning-foreground">
                                <ShieldQuestionIcon className="size-4" />
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                  <span className="truncate text-sm font-medium text-foreground">
                                    {entry.nodeLabel}
                                  </span>
                                  <span className="rounded bg-foreground/[0.06] px-1.5 py-0.5 text-2xs text-muted-foreground">
                                    {entry.graph.name}
                                  </span>
                                  <span className="ms-auto shrink-0 text-2xs text-muted-foreground tabular-nums">
                                    <RelativeTime timestamp={entry.run.startedAt} />
                                  </span>
                                </div>
                                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                                  {entry.prompt}
                                </p>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 ps-9">
                              <Button
                                size="xs"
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
                                size="xs"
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
                                size="xs"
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
                            onClick={() =>
                              void navigate({
                                to: "/$environmentId/$threadId",
                                params: buildThreadRouteParams(
                                  scopeThreadRef(thread.environmentId, thread.id),
                                ),
                              })
                            }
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
                                  {thread.title}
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

                {/* 3. Room Mentions */}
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
                            <span className="rounded-full bg-warning/20 px-2 py-0.5 text-2xs font-semibold text-warning-foreground tabular-nums">
                              {room.mentionCount} ping{room.mentionCount === 1 ? "" : "s"}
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
                    <h2 className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                      Pings &amp; routine alerts · {regularInbox.length}
                    </h2>
                    <ul className="flex flex-col gap-2">
                      {regularInbox.map((item) => {
                        const parsed = parseApprovalRef(item.summary);
                        const sender =
                          item.agentId === "routine" ? "routine" : botName(item.agentId);
                        const cleanSummary = item.summary
                          .replace(/\s*\[?flow:[^\s\]]+\]?/g, "")
                          .trim();
                        return (
                          <li
                            key={item.id}
                            className="flex items-start gap-3 rounded-xl border border-border/65 bg-card/55 p-3.5 transition-colors hover:bg-card/85"
                          >
                            <BotAvatar id={item.agentId} name={sender} />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-baseline gap-2">
                                <span className="truncate text-sm font-medium text-foreground">
                                  @{sender}
                                </span>
                                <span className="text-2xs text-muted-foreground tabular-nums">
                                  <RelativeTime timestamp={item.createdAt} />
                                </span>
                              </div>
                              <p className="mt-1 text-sm leading-relaxed text-foreground/90">
                                {cleanSummary}
                              </p>
                              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                                {parsed ? (
                                  <>
                                    <Button
                                      size="xs"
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
                                      size="xs"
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
                                    size="xs"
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
                                  size="xs"
                                  variant="ghost-muted"
                                  className="ms-auto"
                                  onClick={() => resolveInbox(item.id)}
                                >
                                  <CheckIcon className="size-3.5" />
                                  Dismiss
                                </Button>
                              </div>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ) : null}
              </>
            )}
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}
