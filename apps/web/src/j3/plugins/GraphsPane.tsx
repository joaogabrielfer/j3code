/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import type { J3Graph, J3GraphNode, J3GraphNodeRunState, J3GraphRun } from "@t3tools/contracts";
import { useRef, useState } from "react";
import {
  CalendarClockIcon,
  CheckIcon,
  CpuIcon,
  FileTextIcon,
  GitBranchIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  RobotIcon,
  ShieldCheckIcon,
  TerminalIcon,
  Trash2Icon,
  WrenchIcon,
  XIcon,
} from "~/classicIcons";
import { RelativeTime } from "~/components/RelativeTime";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { j3Api } from "../j3Api";
import { runJ3 } from "../j3Store";
import { buildOpenBotMirrorGraphs } from "../openbotGraphPresets";
import { useJ3Query } from "../useJ3Query";
import type { J3PaneProps } from "./J3PluginSurface";
import { PaneHeader } from "./PaneParts";

const NODE_KIND_META: Record<
  J3GraphNode["kind"],
  { readonly label: string; readonly icon: typeof TerminalIcon; readonly tone: string }
> = {
  trigger: { label: "Trigger", icon: CalendarClockIcon, tone: "text-foreground/80" },
  gpu_lease: { label: "GPU Lock", icon: CpuIcon, tone: "text-warning-foreground" },
  tool: { label: "Tool", icon: WrenchIcon, tone: "text-info-foreground" },
  shell: { label: "Shell", icon: TerminalIcon, tone: "text-info-foreground" },
  gate: { label: "Gate", icon: GitBranchIcon, tone: "text-foreground/90" },
  agent: { label: "Agent", icon: RobotIcon, tone: "text-success-foreground" },
  human_approval: {
    label: "Approval",
    icon: ShieldCheckIcon,
    tone: "text-warning-foreground",
  },
  artifact_publish: {
    label: "Artifact",
    icon: FileTextIcon,
    tone: "text-foreground/80",
  },
};

function statusDotClass(status: J3GraphNodeRunState["status"] | undefined): string {
  switch (status) {
    case "running":
      return "bg-info";
    case "succeeded":
      return "bg-success";
    case "failed":
      return "bg-destructive";
    case "waiting_approval":
      return "bg-warning";
    case "skipped":
      return "bg-muted-foreground/40";
    default:
      return "bg-border";
  }
}

function summarizeNodeConfig(node: J3GraphNode): string {
  const cfg = node.config;
  if (node.kind === "trigger") {
    const cron = typeof cfg.cron === "string" ? cfg.cron : null;
    const tz = typeof cfg.timezone === "string" ? cfg.timezone : null;
    const tk = typeof cfg.triggerKind === "string" ? cfg.triggerKind : "manual";
    return cron ? `${cron}${tz ? ` · ${tz}` : ""}` : tk;
  }
  if (node.kind === "gpu_lease") {
    const mode = typeof cfg.mode === "string" ? cfg.mode : "shared";
    const res = typeof cfg.resource === "string" ? cfg.resource : "gpu";
    return `${mode} · ${res}`;
  }
  if (node.kind === "shell" && Array.isArray(cfg.argv)) {
    return cfg.argv.join(" ");
  }
  if (node.kind === "tool") {
    if (Array.isArray(cfg.command)) return cfg.command.join(" ");
    if (typeof cfg.tool === "string") return cfg.tool;
  }
  if (node.kind === "gate" && typeof cfg.expression === "string") {
    return cfg.expression;
  }
  if (node.kind === "agent" && typeof cfg.promptTemplate === "string") {
    return cfg.promptTemplate;
  }
  if (node.kind === "human_approval" && typeof cfg.title === "string") {
    return cfg.title;
  }
  if (node.kind === "artifact_publish" && typeof cfg.slug === "string") {
    return `art:${cfg.slug}`;
  }
  return "";
}

function topoOrderNodes(graph: J3Graph): ReadonlyArray<J3GraphNode> {
  const byId = new Map(graph.nodes.map((node) => [node.id, node] as const));
  const indeg = new Map<string, number>(graph.nodes.map((node) => [node.id, 0]));
  const adj = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) continue;
    indeg.set(edge.to, (indeg.get(edge.to) ?? 0) + 1);
    const list = adj.get(edge.from);
    if (list) list.push(edge.to);
    else adj.set(edge.from, [edge.to]);
  }
  const queue = graph.nodes.filter((n) => (indeg.get(n.id) ?? 0) === 0).map((n) => n.id);
  const ordered: J3GraphNode[] = [];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = byId.get(id);
    if (node) ordered.push(node);
    for (const next of adj.get(id) ?? []) {
      const rem = (indeg.get(next) ?? 1) - 1;
      indeg.set(next, rem);
      if (rem <= 0) queue.push(next);
    }
  }
  for (const node of graph.nodes) {
    if (!seen.has(node.id)) ordered.push(node);
  }
  return ordered;
}

/**
 * Right-panel programmatic Graphs & Routines view.
 * Visualizes hybrid deterministic + agent DAGs, RW GPU locks, live run states,
 * human approval gates, and one-click OpenBot workflow mirroring.
 */
export function GraphsPane(props: J3PaneProps & { readonly agentId: string | null }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [panning, setPanning] = useState(false);
  const pan = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);

  const graphsQuery = useJ3Query("graphs:all", () => j3Api.listGraphs(), {
    visible: props.visible,
  });
  const graphs = graphsQuery.data ?? [];
  const activeGraph =
    graphs.find((g) => g.id === selectedId) ??
    (props.agentId ? graphs.find((g) => g.agentId === props.agentId) : undefined) ??
    graphs[0] ??
    null;

  const runsQuery = useJ3Query(
    `graph-runs:${activeGraph?.id ?? "none"}`,
    () => (activeGraph ? j3Api.listGraphRuns(activeGraph.id, 10) : Promise.resolve([])),
    { visible: props.visible && activeGraph !== null },
  );
  const runs = runsQuery.data ?? [];
  const latestRun: J3GraphRun | null = runs[0] ?? null;

  const mirrorOpenBot = async () => {
    setBusy(true);
    try {
      const existingNames = new Set(graphs.map((g) => g.name));
      const presets = buildOpenBotMirrorGraphs(props.agentId);
      let created = 0;
      for (const preset of presets) {
        if (existingNames.has(preset.name)) continue;
        await j3Api.createGraph(preset);
        created += 1;
      }
      await graphsQuery.reload();
      toastManager.add({
        type: "success",
        title:
          created > 0
            ? `Mirrored ${created} OpenBot ${created === 1 ? "graph" : "graphs"}`
            : "OpenBot graphs are already mirrored",
      });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Could not mirror OpenBot setup",
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusy(false);
    }
  };

  const createQuickRoutine = async () => {
    setBusy(true);
    try {
      const created = await j3Api.createGraph({
        agentId: props.agentId,
        name: "New routine",
        description: "Trigger -> agent routine",
        enabled: true,
        kind: "routine",
        nodes: [
          {
            id: "trigger",
            kind: "trigger",
            label: "Daily 09:00",
            config: { triggerKind: "cron", cron: "0 9 * * *", timezone: "America/Recife" },
          },
          {
            id: "run_agent",
            kind: "agent",
            label: "Run bound agent",
            config: {
              agentId: props.agentId ?? "self",
              promptTemplate: "Run your scheduled check and summarize any updates.",
            },
          },
        ],
        edges: [{ id: "e1", from: "trigger", to: "run_agent" }],
      });
      await graphsQuery.reload();
      setSelectedId(created.id);
    } finally {
      setBusy(false);
    }
  };

  const triggerRun = async (graph: J3Graph) => {
    setBusy(true);
    try {
      await runJ3("Graph run failed", () => j3Api.runGraph(graph.id, { triggerKind: "manual" }));
      await runsQuery.reload();
    } finally {
      setBusy(false);
    }
  };

  const toggleEnabled = async (graph: J3Graph, enabled: boolean) => {
    await runJ3("Could not update graph", () => j3Api.updateGraph({ id: graph.id, enabled }));
    await graphsQuery.reload();
  };

  const removeGraph = async (graph: J3Graph) => {
    await runJ3("Could not delete graph", () => j3Api.deleteGraph(graph.id));
    if (selectedId === graph.id) setSelectedId(null);
    await graphsQuery.reload();
  };

  const resolveApproval = async (runId: string, nodeId: string, decision: "approve" | "reject") => {
    setBusy(true);
    try {
      await runJ3("Could not resolve approval", () =>
        j3Api.resolveGraphApproval(runId, { nodeId, decision }),
      );
      await runsQuery.reload();
    } finally {
      setBusy(false);
    }
  };

  const orderedNodes = activeGraph ? topoOrderNodes(activeGraph) : [];
  const inspectedNode =
    orderedNodes.find((n) => n.id === selectedNodeId) ?? orderedNodes[0] ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <PaneHeader>
        <span className="font-medium text-foreground">Graphs &amp; routines</span>
        <div className="ms-auto flex items-center gap-1">
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={busy}
            onClick={() => void mirrorOpenBot()}
          >
            <RefreshCwIcon className="size-3" />
            Mirror OpenBot
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => void createQuickRoutine()}
          >
            <PlusIcon className="size-3" />
            New
          </Button>
        </div>
      </PaneHeader>

      {graphsQuery.loading && graphs.length === 0 ? (
        <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
          Loading graphs...
        </div>
      ) : graphs.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <p className="max-w-xs text-sm text-muted-foreground">
            No routines or programmatic graphs yet. Mirror your OpenBot TikTok &amp; career
            pipelines or create a new routine.
          </p>
          <div className="flex items-center gap-2">
            <Button size="sm" disabled={busy} onClick={() => void mirrorOpenBot()}>
              Mirror OpenBot setup
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void createQuickRoutine()}
            >
              <PlusIcon className="size-3.5" />
              New routine
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Graph selector strip */}
          <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-border/60 px-3 py-2 [scrollbar-width:none]">
            {graphs.map((graph) => {
              const selected = graph.id === activeGraph?.id;
              return (
                <button
                  key={graph.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(graph.id);
                    setSelectedNodeId(null);
                  }}
                  className={cn(
                    "flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors",
                    selected
                      ? "border-border bg-card font-medium text-foreground"
                      : "border-transparent text-muted-foreground hover:bg-fill-hover hover:text-foreground",
                  )}
                >
                  <span
                    className={cn(
                      "size-1.5 rounded-full",
                      graph.enabled ? "bg-success" : "bg-muted-foreground/40",
                    )}
                  />
                  <span className="max-w-48 truncate">{graph.name}</span>
                </button>
              );
            })}
          </div>

          {activeGraph ? (
            <div
              className={cn(
                "flex min-h-0 flex-1 flex-col overflow-auto px-3.5 py-3",
                panning && "cursor-grabbing select-none",
              )}
              onMouseDown={(event) => {
                if (event.button === 1) event.preventDefault();
              }}
              onAuxClick={(event) => {
                if (event.button === 1) event.preventDefault();
              }}
              onPointerDown={(event) => {
                if (event.button !== 1) return;
                event.preventDefault();
                event.currentTarget.setPointerCapture(event.pointerId);
                pan.current = {
                  pointerId: event.pointerId,
                  startX: event.clientX,
                  startY: event.clientY,
                  scrollLeft: event.currentTarget.scrollLeft,
                  scrollTop: event.currentTarget.scrollTop,
                };
                setPanning(true);
              }}
              onPointerMove={(event) => {
                const active = pan.current;
                if (!active || active.pointerId !== event.pointerId) return;
                event.currentTarget.scrollLeft =
                  active.scrollLeft - (event.clientX - active.startX);
                event.currentTarget.scrollTop = active.scrollTop - (event.clientY - active.startY);
              }}
              onPointerUp={(event) => {
                if (pan.current?.pointerId !== event.pointerId) return;
                pan.current = null;
                setPanning(false);
              }}
              onPointerCancel={() => {
                pan.current = null;
                setPanning(false);
              }}
            >
              {/* Active graph header */}
              <div className="mb-3 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="truncate text-sm font-medium text-foreground">
                      {activeGraph.name}
                    </h3>
                    <span className="rounded bg-foreground/[0.06] px-1.5 py-0.5 text-2xs text-muted-foreground">
                      {activeGraph.kind}
                    </span>
                  </div>
                  {activeGraph.description ? (
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {activeGraph.description}
                    </p>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Switch
                    checked={activeGraph.enabled}
                    onCheckedChange={(checked) => void toggleEnabled(activeGraph, checked)}
                  />
                  <Button size="xs" disabled={busy} onClick={() => void triggerRun(activeGraph)}>
                    <PlayIcon className="size-3" />
                    Run
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={`Delete ${activeGraph.name}`}
                    onClick={() => void removeGraph(activeGraph)}
                  >
                    <Trash2Icon className="size-3.5" />
                  </Button>
                </div>
              </div>

              {/* Topological pipeline flow */}
              <ol className="relative flex flex-col gap-1.5">
                {orderedNodes.map((node, index) => {
                  const meta = NODE_KIND_META[node.kind];
                  const Icon = meta.icon;
                  const nodeState = latestRun?.nodeStates[node.id];
                  const isWaiting = nodeState?.status === "waiting_approval";
                  const isSelected = inspectedNode?.id === node.id;
                  const summary = summarizeNodeConfig(node);
                  return (
                    <li key={node.id} className="relative flex flex-col">
                      <button
                        type="button"
                        onClick={() => setSelectedNodeId(node.id)}
                        className={cn(
                          "flex w-full cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors",
                          isSelected
                            ? "border-border bg-card"
                            : "border-border/50 bg-card/40 hover:bg-card/80",
                        )}
                      >
                        <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-lg bg-foreground/[0.05]">
                          <Icon className={cn("size-3.5", meta.tone)} aria-hidden />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-medium text-foreground">
                              {node.label}
                            </span>
                            <span className="flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
                              <span>{meta.label}</span>
                              <span
                                className={cn(
                                  "size-2 rounded-full",
                                  statusDotClass(nodeState?.status),
                                )}
                                aria-label={nodeState?.status ?? "idle"}
                              />
                            </span>
                          </div>
                          {summary ? (
                            <p className="mt-0.5 line-clamp-2 font-mono text-2xs text-muted-foreground">
                              {summary}
                            </p>
                          ) : null}
                          {nodeState?.error ? (
                            <p className="mt-1 text-2xs text-destructive">{nodeState.error}</p>
                          ) : null}
                        </div>
                      </button>

                      {isWaiting && latestRun ? (
                        <div className="mt-1 flex items-center justify-between gap-2 rounded-lg border border-warning/30 bg-warning-surface px-3 py-1.5 text-xs">
                          <span className="text-foreground/90">Paused for your approval</span>
                          <div className="flex items-center gap-1">
                            <Button
                              size="xs"
                              disabled={busy}
                              onClick={() => void resolveApproval(latestRun.id, node.id, "approve")}
                            >
                              <CheckIcon className="size-3" />
                              Approve
                            </Button>
                            <Button
                              size="xs"
                              variant="ghost-muted"
                              disabled={busy}
                              onClick={() => void resolveApproval(latestRun.id, node.id, "reject")}
                            >
                              <XIcon className="size-3" />
                              Reject
                            </Button>
                          </div>
                        </div>
                      ) : null}

                      {index < orderedNodes.length - 1 ? (
                        <div className="ms-6 h-2.5 w-px bg-border/80" aria-hidden="true" />
                      ) : null}
                    </li>
                  );
                })}
              </ol>

              {/* Recent runs */}
              {runs.length > 0 ? (
                <div className="mt-4 border-t border-border/60 pt-3">
                  <div className="mb-1.5 flex items-center justify-between text-2xs font-medium text-muted-foreground">
                    <span>Recent runs</span>
                    <span>{runs.length}</span>
                  </div>
                  <ul className="flex flex-col gap-1">
                    {runs.slice(0, 5).map((run) => (
                      <li
                        key={run.id}
                        className="flex items-center justify-between rounded-lg bg-foreground/[0.03] px-2.5 py-1.5 text-2xs"
                      >
                        <span className="flex items-center gap-1.5 text-foreground/85">
                          <span
                            className={cn(
                              "size-1.5 rounded-full",
                              run.status === "succeeded"
                                ? "bg-success"
                                : run.status === "failed"
                                  ? "bg-destructive"
                                  : run.status === "waiting_approval"
                                    ? "bg-warning"
                                    : "bg-info",
                            )}
                          />
                          {run.status.replace("_", " ")} · {run.triggerKind}
                        </span>
                        <span className="text-muted-foreground tabular-nums">
                          <RelativeTime timestamp={run.startedAt} />
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
