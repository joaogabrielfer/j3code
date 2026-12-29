/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import type {
  J3Graph,
  J3GraphEdge,
  J3GraphNode,
  J3GraphNodeKind,
  J3GraphNodeRunState,
  J3GraphPortType,
  J3GraphRun,
} from "@t3tools/contracts";
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import {
  CalendarClockIcon,
  CheckIcon,
  CpuIcon,
  FileTextIcon,
  GitBranchIcon,
  GitForkIcon,
  Globe2,
  Link2OffIcon,
  Maximize2Icon,
  PlayIcon,
  Plug2Icon,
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
import { Input } from "~/components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Switch } from "~/components/ui/switch";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { j3Api } from "../j3Api";
import { runJ3 } from "../j3Store";
import { buildOpenBotMirrorGraphs } from "../openbotGraphPresets";
import { useJ3Query } from "../useJ3Query";
import type { J3PaneProps } from "./J3PluginSurface";
import { PaneHeader } from "./PaneParts";

const NODE_WIDTH = 228;
const NODE_HEIGHT = 86;
const COL_STEP = 286;
const ROW_STEP = 122;
const CANVAS_PAD = 64;
const DRAG_THRESHOLD = 3;

let localIdSeq = 0;
function nextLocalId(prefix: string): string {
  localIdSeq += 1;
  return `${prefix}_${localIdSeq}_${Math.random().toString(36).slice(2, 6)}`;
}

const PORT_TONE: Record<J3GraphPortType, { readonly dot: string; readonly stroke: string }> = {
  trigger: { dot: "bg-warning", stroke: "var(--warning)" },
  json: { dot: "bg-info", stroke: "var(--info)" },
  text: { dot: "bg-muted-foreground", stroke: "var(--muted-foreground)" },
  boolean: { dot: "bg-success", stroke: "var(--success)" },
  media: { dot: "bg-primary", stroke: "var(--primary)" },
  artifact: { dot: "bg-info", stroke: "var(--info)" },
  signal: { dot: "bg-warning", stroke: "var(--warning)" },
};

const NODE_KIND_META: Record<
  J3GraphNodeKind,
  {
    readonly label: string;
    readonly icon: typeof TerminalIcon;
    readonly tone: string;
    readonly defaultIn: J3GraphPortType | null;
    readonly defaultOut: J3GraphPortType;
  }
> = {
  trigger: {
    label: "Trigger",
    icon: CalendarClockIcon,
    tone: "text-warning-foreground",
    defaultIn: null,
    defaultOut: "trigger",
  },
  shell: {
    label: "Script / Shell",
    icon: TerminalIcon,
    tone: "text-info-foreground",
    defaultIn: "trigger",
    defaultOut: "json",
  },
  tool: {
    label: "CLI Tool",
    icon: WrenchIcon,
    tone: "text-info-foreground",
    defaultIn: "json",
    defaultOut: "json",
  },
  mcp_tool: {
    label: "MCP Tool",
    icon: Plug2Icon,
    tone: "text-info-foreground",
    defaultIn: "json",
    defaultOut: "json",
  },
  browser: {
    label: "Browser",
    icon: Globe2,
    tone: "text-primary",
    defaultIn: "json",
    defaultOut: "media",
  },
  gpu_lease: {
    label: "GPU Lock",
    icon: CpuIcon,
    tone: "text-warning-foreground",
    defaultIn: "trigger",
    defaultOut: "signal",
  },
  gate: {
    label: "Gate",
    icon: GitForkIcon,
    tone: "text-success-foreground",
    defaultIn: "json",
    defaultOut: "boolean",
  },
  condition: {
    label: "If / Branch",
    icon: GitForkIcon,
    tone: "text-success-foreground",
    defaultIn: "json",
    defaultOut: "boolean",
  },
  agent: {
    label: "Agent",
    icon: RobotIcon,
    tone: "text-primary",
    defaultIn: "json",
    defaultOut: "json",
  },
  human_approval: {
    label: "Approval",
    icon: ShieldCheckIcon,
    tone: "text-warning-foreground",
    defaultIn: "json",
    defaultOut: "boolean",
  },
  artifact_publish: {
    label: "Artifact",
    icon: FileTextIcon,
    tone: "text-info-foreground",
    defaultIn: "json",
    defaultOut: "artifact",
  },
};

const ADDABLE_KINDS: ReadonlyArray<J3GraphNodeKind> = [
  "trigger",
  "shell",
  "condition",
  "mcp_tool",
  "browser",
  "gpu_lease",
  "agent",
  "human_approval",
  "artifact_publish",
];

function statusDotClass(status: J3GraphNodeRunState["status"] | undefined): string {
  switch (status) {
    case "running":
      return "bg-info";
    case "succeeded":
      return "bg-success";
    case "waiting_approval":
      return "bg-warning";
    case "failed":
      return "bg-destructive";
    case "skipped":
      return "bg-muted-foreground/30";
    default:
      return "bg-muted-foreground/40";
  }
}

function summarizeNodeConfig(node: J3GraphNode): string {
  const cfg = node.config;
  if (node.kind === "trigger") {
    const cron = typeof cfg.cron === "string" ? cfg.cron : null;
    const tz = typeof cfg.timezone === "string" ? cfg.timezone : null;
    const kind = typeof cfg.triggerKind === "string" ? cfg.triggerKind : "manual";
    return cron ? `${cron}${tz ? ` · ${tz}` : ""}` : kind;
  }
  if (node.kind === "shell") {
    if (Array.isArray(cfg.argv)) return cfg.argv.map(String).join(" ");
    if (typeof cfg.command === "string") return cfg.command;
  }
  if (node.kind === "tool") {
    if (Array.isArray(cfg.command)) return cfg.command.map(String).join(" ");
    if (typeof cfg.tool === "string") return cfg.tool;
  }
  if (node.kind === "mcp_tool") {
    if (typeof cfg.toolName === "string") return cfg.toolName;
  }
  if (node.kind === "browser") {
    const prof = typeof cfg.profileId === "string" ? `[${cfg.profileId}] ` : "";
    const url = typeof cfg.url === "string" ? cfg.url : (cfg.action ?? "open");
    return `${prof}${String(url)}`;
  }
  if (node.kind === "gpu_lease") {
    const mode = typeof cfg.mode === "string" ? cfg.mode : "shared";
    const resource = typeof cfg.resource === "string" ? cfg.resource : "gpu";
    return `${mode} · ${resource}`;
  }
  if (node.kind === "gate" || node.kind === "condition") {
    const expr =
      typeof cfg.expr === "string"
        ? cfg.expr
        : typeof cfg.predicate === "string"
          ? cfg.predicate
          : typeof cfg.expression === "string"
            ? cfg.expression
            : "true";
    return `if (${expr})`;
  }
  if (node.kind === "agent") {
    const target = typeof cfg.agentId === "string" ? `@${cfg.agentId} · ` : "";
    const prompt = typeof cfg.promptTemplate === "string" ? cfg.promptTemplate : "Wake agent";
    return `${target}${prompt}`;
  }
  if (node.kind === "human_approval") {
    if (typeof cfg.prompt === "string") return cfg.prompt;
    if (typeof cfg.title === "string") return cfg.title;
  }
  if (node.kind === "artifact_publish") {
    if (typeof cfg.slug === "string") return `/art:${cfg.slug}`;
  }
  return "";
}

interface CanvasNode {
  readonly key: string;
  readonly graphId: string;
  readonly graphName: string;
  readonly node: J3GraphNode;
  readonly x: number;
  readonly y: number;
  readonly runState?: J3GraphNodeRunState | undefined;
  readonly activeRunId?: string | undefined;
}

interface CanvasEdge {
  readonly key: string;
  readonly graphId: string;
  readonly edge: J3GraphEdge;
  readonly fromKey: string;
  readonly toKey: string;
}

/**
 * Computes DaVinci-style left-to-right topological positions for a single graph when nodes do not
 * have explicit persisted 2D coordinates.
 */
function layoutSingleGraph(
  graph: J3Graph,
  run: J3GraphRun | null,
  localPositions: Record<string, { readonly x: number; readonly y: number }>,
  offsetY = 0,
): { readonly nodes: ReadonlyArray<CanvasNode>; readonly edges: ReadonlyArray<CanvasEdge> } {
  const rank = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  const indegree = new Map<string, number>();
  for (const node of graph.nodes) {
    rank.set(node.id, 0);
    outgoing.set(node.id, []);
    indegree.set(node.id, 0);
  }
  for (const edge of graph.edges) {
    if (!rank.has(edge.from) || !rank.has(edge.to) || edge.from === edge.to) continue;
    outgoing.get(edge.from)?.push(edge.to);
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
  }
  const queue = graph.nodes.filter((n) => (indegree.get(n.id) ?? 0) === 0).map((n) => n.id);
  while (queue.length > 0) {
    const id = queue.shift()!;
    const r = rank.get(id) ?? 0;
    for (const next of outgoing.get(id) ?? []) {
      if (r + 1 > (rank.get(next) ?? 0)) rank.set(next, r + 1);
      const rem = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, rem);
      if (rem === 0) queue.push(next);
    }
  }

  const byCol = new Map<number, J3GraphNode[]>();
  for (const node of graph.nodes) {
    const col = rank.get(node.id) ?? 0;
    const list = byCol.get(col);
    if (list) list.push(node);
    else byCol.set(col, [node]);
  }
  const maxColHeight = Math.max(1, ...[...byCol.values()].map((list) => list.length));

  const nodes: CanvasNode[] = [];
  for (const [col, colNodes] of byCol.entries()) {
    const startY = offsetY + ((maxColHeight - colNodes.length) * ROW_STEP) / 2;
    colNodes.forEach((node, rowIdx) => {
      const key = `${graph.id}:${node.id}`;
      const local = localPositions[key];
      const x = local?.x ?? node.position?.x ?? col * COL_STEP;
      const y = local?.y ?? node.position?.y ?? Math.round(startY + rowIdx * ROW_STEP);
      nodes.push({
        key,
        graphId: graph.id,
        graphName: graph.name,
        node,
        x,
        y,
        runState: run?.nodeStates[node.id],
        activeRunId: run?.id,
      });
    });
  }
  const edges: CanvasEdge[] = graph.edges
    .filter((edge) => rank.has(edge.from) && rank.has(edge.to))
    .map((edge) => ({
      key: `${graph.id}:${edge.id}`,
      graphId: graph.id,
      edge,
      fromKey: `${graph.id}:${edge.from}`,
      toKey: `${graph.id}:${edge.to}`,
    }));
  return { nodes, edges };
}

/**
 * Merges multiple routines/graphs onto one DaVinci-style unified canvas, coalescing matching
 * central `agent` hub nodes so all triggers & scripts visibly converge into the same agent node.
 */
function layoutUnifiedGraphs(
  graphs: ReadonlyArray<J3Graph>,
  localPositions: Record<string, { readonly x: number; readonly y: number }>,
): { readonly nodes: ReadonlyArray<CanvasNode>; readonly edges: ReadonlyArray<CanvasEdge> } {
  const nodes: CanvasNode[] = [];
  const edges: CanvasEdge[] = [];
  const sharedAgentHub = new Map<string, string>();
  let cursorY = 0;

  for (const graph of graphs) {
    const laid = layoutSingleGraph(graph, null, localPositions, cursorY);
    const remap = new Map<string, string>();
    let maxY = cursorY + NODE_HEIGHT;

    for (const item of laid.nodes) {
      const targetAgent =
        item.node.kind === "agent"
          ? typeof item.node.config.agentId === "string"
            ? item.node.config.agentId
            : (graph.agentId ?? item.node.label)
          : null;
      if (targetAgent && sharedAgentHub.has(targetAgent)) {
        remap.set(item.key, sharedAgentHub.get(targetAgent)!);
        continue;
      }
      if (targetAgent) {
        sharedAgentHub.set(targetAgent, item.key);
      }
      nodes.push(item);
      if (item.y + NODE_HEIGHT > maxY) maxY = item.y + NODE_HEIGHT;
    }

    for (const edge of laid.edges) {
      edges.push({
        ...edge,
        fromKey: remap.get(edge.fromKey) ?? edge.fromKey,
        toKey: remap.get(edge.toKey) ?? edge.toKey,
      });
    }
    cursorY = maxY + 64;
  }

  // Vertically center each shared agent hub between its incoming feeders.
  for (const hubKey of sharedAgentHub.values()) {
    const idx = nodes.findIndex((n) => n.key === hubKey);
    if (idx === -1) continue;
    const hub = nodes[idx]!;
    if (localPositions[hubKey] || hub.node.position) continue;
    const incomingY = edges
      .filter((e) => e.toKey === hubKey)
      .map((e) => nodes.find((n) => n.key === e.fromKey)?.y)
      .filter((y): y is number => y !== undefined);
    if (incomingY.length > 1) {
      const avgY = Math.round(incomingY.reduce((a, b) => a + b, 0) / incomingY.length);
      const maxFeederX = Math.max(
        hub.x,
        ...edges
          .filter((e) => e.toKey === hubKey)
          .map((e) => (nodes.find((n) => n.key === e.fromKey)?.x ?? 0) + COL_STEP),
      );
      nodes[idx] = { ...hub, x: maxFeederX, y: avgY };
    }
  }

  return { nodes, edges };
}

function portYOffset(kind: J3GraphNodeKind, port: string | undefined): number {
  if (kind === "condition" || kind === "gate") {
    if (port === "true") return Math.round(NODE_HEIGHT * 0.34);
    if (port === "false") return Math.round(NODE_HEIGHT * 0.72);
  }
  return Math.round(NODE_HEIGHT * 0.5);
}

export function GraphsPane(props: J3PaneProps) {
  const { channelId, visible } = props;
  const agentId = channelId.startsWith("thread_") ? channelId.slice("thread_".length) : null;

  const graphsQuery = useJ3Query("graphs:all", () => j3Api.listGraphs(), { visible });
  const graphs = graphsQuery.data ?? [];
  const [viewMode, setViewMode] = useState<"single" | "unified">("single");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedNodeKey, setSelectedNodeKey] = useState<string | null>(null);
  const [connectingFrom, setConnectingFrom] = useState<{
    readonly graphId: string;
    readonly nodeId: string;
    readonly port: string;
  } | null>(null);
  const [zoom, setZoom] = useState(0.92);
  const [localPositions, setLocalPositions] = useState<
    Record<string, { readonly x: number; readonly y: number }>
  >({});
  const [busy, setBusy] = useState(false);
  const [panning, setPanning] = useState(false);
  const [editingLabel, setEditingLabel] = useState<string | null>(null);
  const [editingDetail, setEditingDetail] = useState<string | null>(null);
  const [editingJsonOutput, setEditingJsonOutput] = useState<boolean | null>(null);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const pan = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);
  const dragNode = useRef<{
    key: string;
    graphId: string;
    nodeId: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);

  const activeGraph = graphs.find((g) => g.id === selectedId) ?? graphs[0] ?? null;

  const runsQuery = useJ3Query(
    `graph-runs:${activeGraph?.id ?? "none"}`,
    () => (activeGraph ? j3Api.listGraphRuns(activeGraph.id, 6) : Promise.resolve([])),
    { visible: visible && activeGraph !== null && viewMode === "single", everyMs: 3_000 },
  );
  const runs = runsQuery.data ?? [];
  const latestRun: J3GraphRun | null = runs[0] ?? null;

  const canvasData =
    viewMode === "unified"
      ? layoutUnifiedGraphs(graphs, localPositions)
      : activeGraph
        ? layoutSingleGraph(activeGraph, latestRun, localPositions)
        : { nodes: [], edges: [] };

  const nodeByKey = new Map(canvasData.nodes.map((item) => [item.key, item]));
  const selectedCanvasNode =
    (selectedNodeKey ? nodeByKey.get(selectedNodeKey) : null) ?? canvasData.nodes[0] ?? null;
  const inspectedGraph = selectedCanvasNode
    ? (graphs.find((g) => g.id === selectedCanvasNode.graphId) ?? activeGraph)
    : activeGraph;

  const minX = Math.min(0, ...canvasData.nodes.map((n) => n.x)) - CANVAS_PAD;
  const minY = Math.min(0, ...canvasData.nodes.map((n) => n.y)) - CANVAS_PAD;
  const maxX = Math.max(640, ...canvasData.nodes.map((n) => n.x + NODE_WIDTH)) + CANVAS_PAD;
  const maxY = Math.max(360, ...canvasData.nodes.map((n) => n.y + NODE_HEIGHT)) + CANVAS_PAD;
  const canvasWidth = maxX - minX;
  const canvasHeight = maxY - minY;

  const mirrorOpenBot = async () => {
    setBusy(true);
    try {
      const existingNames = new Set(graphs.map((g) => g.name));
      const presets = buildOpenBotMirrorGraphs(agentId).filter((p) => !existingNames.has(p.name));
      if (presets.length === 0) {
        toastManager.add({
          type: "info",
          title: "OpenBot pipelines already mirrored",
          description: "All OpenBot routines and unified hubs are already present.",
        });
        return;
      }
      for (const preset of presets) {
        await j3Api.createGraph(preset);
      }
      await graphsQuery.reload();
      toastManager.add({
        type: "success",
        title: `Mirrored ${presets.length} OpenBot pipelines`,
        description: "Switch to Unified view to see triggers & scripts converge into agent hubs.",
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
        agentId,
        name: "New routine graph",
        description: "Cron trigger -> Python script -> Condition -> Agent (JSON output)",
        kind: "graph",
        enabled: true,
        nodes: [
          {
            id: "trigger",
            kind: "trigger",
            label: "Daily 09:00",
            outputType: "trigger",
            config: { triggerKind: "cron", cron: "0 9 * * *", timezone: "America/Recife" },
          },
          {
            id: "collect",
            kind: "shell",
            label: "Collect metrics",
            inputType: "trigger",
            outputType: "json",
            config: { argv: ["python3", "-c", 'print(\'{"ok": true, "items": 3}\')'] },
          },
          {
            id: "check",
            kind: "condition",
            label: "Has updates?",
            inputType: "json",
            outputType: "boolean",
            config: { expr: "collect.json.items > 0" },
          },
          {
            id: "agent_hub",
            kind: "agent",
            label: "Analyze & summarize",
            inputType: "json",
            outputType: "json",
            outputSchema: { summary: "string", action: "string" },
            config: {
              agentId: agentId ?? undefined,
              promptTemplate: "Analyze collected metrics: {{collect.stdout}}",
            },
          },
        ],
        edges: [
          {
            id: "e1",
            from: "trigger",
            to: "collect",
            fromPort: "out",
            toPort: "in",
            portType: "trigger",
          },
          {
            id: "e2",
            from: "collect",
            to: "check",
            fromPort: "out",
            toPort: "in",
            portType: "json",
          },
          {
            id: "e3",
            from: "check",
            to: "agent_hub",
            fromPort: "true",
            toPort: "in",
            branch: "true",
            portType: "boolean",
          },
        ],
      });
      await graphsQuery.reload();
      setSelectedId(created.id);
      setViewMode("single");
    } finally {
      setBusy(false);
    }
  };

  const addNodeToActiveGraph = async (kind: J3GraphNodeKind) => {
    const targetGraph = inspectedGraph ?? activeGraph;
    if (!targetGraph) return;
    const meta = NODE_KIND_META[kind];
    const id = nextLocalId(kind);
    const maxNodeX = Math.max(0, ...targetGraph.nodes.map((n) => n.position?.x ?? 0));
    const newNode: J3GraphNode = {
      id,
      kind,
      label: meta.label,
      ...(meta.defaultIn ? { inputType: meta.defaultIn } : {}),
      outputType: meta.defaultOut,
      position: { x: maxNodeX + COL_STEP, y: 40 },
      config:
        kind === "trigger"
          ? { triggerKind: "cron", cron: "0 12 * * *", timezone: "America/Recife" }
          : kind === "shell"
            ? { argv: ["python3", "script.py"] }
            : kind === "condition"
              ? { expr: "ok == true" }
              : kind === "mcp_tool"
                ? { toolName: "memo_note", args: { content: "{{prev.stdout}}" } }
                : kind === "browser"
                  ? { profileId: "default", action: "open", url: "https://www.tiktok.com" }
                  : kind === "agent"
                    ? { agentId: agentId ?? undefined, promptTemplate: "Handle routine input" }
                    : kind === "human_approval"
                      ? { prompt: "Approve next step?" }
                      : {},
    };
    const prevNode =
      selectedCanvasNode?.graphId === targetGraph.id ? selectedCanvasNode.node : null;
    const nextEdges: ReadonlyArray<J3GraphEdge> = prevNode
      ? [
          ...targetGraph.edges,
          {
            id: nextLocalId("e"),
            from: prevNode.id,
            to: id,
            fromPort: prevNode.kind === "condition" ? "true" : "out",
            toPort: "in",
            portType: prevNode.outputType ?? NODE_KIND_META[prevNode.kind].defaultOut,
          },
        ]
      : targetGraph.edges;
    await runJ3("Could not add node", () =>
      j3Api.updateGraph({
        id: targetGraph.id,
        nodes: [...targetGraph.nodes, newNode],
        edges: nextEdges,
      }),
    );
    await graphsQuery.reload();
    setSelectedNodeKey(`${targetGraph.id}:${id}`);
  };

  const persistNodePosition = async (graphId: string, nodeId: string, x: number, y: number) => {
    const graph = graphs.find((g) => g.id === graphId);
    if (!graph) return;
    const nextNodes = graph.nodes.map((node) =>
      node.id === nodeId ? { ...node, position: { x, y } } : node,
    );
    await j3Api.updateGraph({ id: graphId, nodes: nextNodes }).catch(() => undefined);
    await graphsQuery.reload();
  };

  const connectPorts = async (graphId: string, fromId: string, fromPort: string, toId: string) => {
    if (fromId === toId) return;
    const graph = graphs.find((g) => g.id === graphId);
    if (!graph) return;
    const duplicate = graph.edges.some(
      (e) => e.from === fromId && e.to === toId && (e.fromPort ?? "out") === fromPort,
    );
    if (duplicate) return;
    const fromNode = graph.nodes.find((n) => n.id === fromId);
    const portType =
      fromPort === "true" || fromPort === "false"
        ? "boolean"
        : (fromNode?.outputType ?? (fromNode ? NODE_KIND_META[fromNode.kind].defaultOut : "json"));
    const newEdge: J3GraphEdge = {
      id: nextLocalId("e"),
      from: fromId,
      to: toId,
      fromPort,
      toPort: "in",
      ...(fromPort === "true" || fromPort === "false" ? { branch: fromPort } : {}),
      portType,
    };
    await runJ3("Could not connect nodes", () =>
      j3Api.updateGraph({ id: graph.id, edges: [...graph.edges, newEdge] }),
    );
    await graphsQuery.reload();
  };

  const removeEdge = async (graphId: string, edgeId: string) => {
    const graph = graphs.find((g) => g.id === graphId);
    if (!graph) return;
    await runJ3("Could not disconnect wire", () =>
      j3Api.updateGraph({
        id: graph.id,
        edges: graph.edges.filter((e) => e.id !== edgeId),
      }),
    );
    await graphsQuery.reload();
  };

  const deleteSelectedNode = async () => {
    if (!selectedCanvasNode || !inspectedGraph) return;
    const nodeId = selectedCanvasNode.node.id;
    await runJ3("Could not remove node", () =>
      j3Api.updateGraph({
        id: inspectedGraph.id,
        nodes: inspectedGraph.nodes.filter((n) => n.id !== nodeId),
        edges: inspectedGraph.edges.filter((e) => e.from !== nodeId && e.to !== nodeId),
      }),
    );
    setSelectedNodeKey(null);
    await graphsQuery.reload();
  };

  const saveInspectedNode = async () => {
    if (!selectedCanvasNode || !inspectedGraph) return;
    const node = selectedCanvasNode.node;
    const nextLabel = (editingLabel ?? node.label).trim() || node.label;
    const detailText = editingDetail;
    const nextConfig: Record<string, unknown> = { ...node.config };
    if (detailText !== null) {
      if (node.kind === "trigger") nextConfig.cron = detailText.trim();
      else if (node.kind === "shell") nextConfig.argv = detailText.trim().split(/\s+/);
      else if (node.kind === "condition" || node.kind === "gate")
        nextConfig.expr = detailText.trim();
      else if (node.kind === "mcp_tool") nextConfig.toolName = detailText.trim();
      else if (node.kind === "browser") nextConfig.profileId = detailText.trim();
      else if (node.kind === "agent") nextConfig.promptTemplate = detailText;
      else if (node.kind === "human_approval") nextConfig.prompt = detailText;
      else if (node.kind === "artifact_publish") nextConfig.slug = detailText.trim();
    }
    const wantJson = editingJsonOutput ?? node.outputType === "json";
    const nextNodes = inspectedGraph.nodes.map((candidate) =>
      candidate.id === node.id
        ? {
            ...candidate,
            label: nextLabel,
            outputType:
              node.kind === "agent"
                ? wantJson
                  ? ("json" as const)
                  : ("text" as const)
                : candidate.outputType,
            config: nextConfig,
          }
        : candidate,
    );
    await runJ3("Could not save node", () =>
      j3Api.updateGraph({ id: inspectedGraph.id, nodes: nextNodes }),
    );
    setEditingLabel(null);
    setEditingDetail(null);
    setEditingJsonOutput(null);
    await graphsQuery.reload();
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

  const startNodeDrag = (event: ReactPointerEvent<HTMLDivElement>, item: CanvasNode) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragNode.current = {
      key: item.key,
      graphId: item.graphId,
      nodeId: item.node.id,
      startX: event.clientX,
      startY: event.clientY,
      origX: item.x,
      origY: item.y,
      moved: false,
    };
  };

  const moveNodeDrag = (event: ReactPointerEvent<HTMLDivElement>, item: CanvasNode) => {
    const active = dragNode.current;
    if (!active || active.key !== item.key) return;
    const dx = (event.clientX - active.startX) / zoom;
    const dy = (event.clientY - active.startY) / zoom;
    if (!active.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    active.moved = true;
    const nextX = Math.max(0, Math.round(active.origX + dx));
    const nextY = Math.max(0, Math.round(active.origY + dy));
    setLocalPositions((prev) => ({ ...prev, [item.key]: { x: nextX, y: nextY } }));
  };

  const endNodeDrag = (event: ReactPointerEvent<HTMLDivElement>, item: CanvasNode) => {
    const active = dragNode.current;
    dragNode.current = null;
    if (!active || active.key !== item.key) return;
    if (!active.moved) {
      setSelectedNodeKey(item.key);
      setEditingLabel(null);
      setEditingDetail(null);
      setEditingJsonOutput(null);
      return;
    }
    const finalPos = localPositions[item.key];
    if (finalPos) {
      void persistNodePosition(item.graphId, item.node.id, finalPos.x, finalPos.y).finally(() =>
        setLocalPositions((prev) => {
          const next = { ...prev };
          delete next[item.key];
          return next;
        }),
      );
    }
  };

  const currentDetailValue = (node: J3GraphNode): string => {
    const cfg = node.config;
    if (node.kind === "trigger") return typeof cfg.cron === "string" ? cfg.cron : "";
    if (node.kind === "shell") return Array.isArray(cfg.argv) ? cfg.argv.map(String).join(" ") : "";
    if (node.kind === "condition" || node.kind === "gate")
      return typeof cfg.expr === "string"
        ? cfg.expr
        : typeof cfg.expression === "string"
          ? cfg.expression
          : "";
    if (node.kind === "mcp_tool") return typeof cfg.toolName === "string" ? cfg.toolName : "";
    if (node.kind === "browser") return typeof cfg.profileId === "string" ? cfg.profileId : "";
    if (node.kind === "agent")
      return typeof cfg.promptTemplate === "string" ? cfg.promptTemplate : "";
    if (node.kind === "human_approval")
      return typeof cfg.prompt === "string"
        ? cfg.prompt
        : typeof cfg.title === "string"
          ? cfg.title
          : "";
    if (node.kind === "artifact_publish") return typeof cfg.slug === "string" ? cfg.slug : "";
    return "";
  };

  const outgoingFromSelected = selectedCanvasNode
    ? canvasData.edges.filter((e) => e.fromKey === selectedCanvasNode.key)
    : [];

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <PaneHeader>
        <div
          role="radiogroup"
          aria-label="Graph view mode"
          className="relative grid shrink-0 grid-cols-2 items-center rounded-md bg-foreground/[0.06] p-0.5 ring-1 ring-inset ring-foreground/[0.07]"
        >
          <span
            aria-hidden
            className={cn(
              "pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 w-[calc(50%-2px)] rounded-sm bg-background/95 shadow-xs ring-1 ring-foreground/[0.08] transition-transform duration-150 ease-out motion-reduce:transition-none",
              viewMode === "unified" && "translate-x-full",
            )}
          />
          <button
            type="button"
            role="radio"
            aria-checked={viewMode === "single"}
            onClick={() => setViewMode("single")}
            className={cn(
              "relative z-10 flex h-5 cursor-pointer items-center justify-center rounded-sm px-2 text-2xs font-medium outline-none transition-colors",
              viewMode === "single"
                ? "text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Routine
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={viewMode === "unified"}
            onClick={() => setViewMode("unified")}
            className={cn(
              "relative z-10 flex h-5 cursor-pointer items-center justify-center rounded-sm px-2 text-2xs font-medium outline-none transition-colors",
              viewMode === "unified"
                ? "text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            All ({graphs.length})
          </button>
        </div>

        <div className="ms-auto flex items-center gap-1">
          {inspectedGraph ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button size="xs" variant="outline" disabled={busy}>
                    <PlusIcon className="size-3" />
                    Node
                  </Button>
                }
              />
              <MenuPopup align="end">
                {ADDABLE_KINDS.map((kind) => {
                  const meta = NODE_KIND_META[kind];
                  const Icon = meta.icon;
                  return (
                    <MenuItem key={kind} onClick={() => void addNodeToActiveGraph(kind)}>
                      <Icon className={cn("size-3.5", meta.tone)} />
                      {meta.label}
                    </MenuItem>
                  );
                })}
              </MenuPopup>
            </Menu>
          ) : null}
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={busy}
            onClick={() => void mirrorOpenBot()}
          >
            <RefreshCwIcon className="size-3" />
            OpenBot
          </Button>
          <Button
            size="xs"
            variant="ghost-muted"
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
          Loading node graphs...
        </div>
      ) : graphs.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <GitBranchIcon className="size-8 text-muted-foreground/40" />
          <p className="max-w-xs text-sm text-muted-foreground">
            Build DaVinci-style typed node graphs for your routines: cron triggers, Python scripts,
            if-conditions, MCP tools, Playwright browser profiles, and JSON-output agent hubs.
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
              New graph
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Top toolbar: routine filter strip + active controls */}
          <div className="flex shrink-0 items-center gap-1.5 border-b border-border/60 px-3 py-1.5">
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
              {graphs.map((graph) => {
                const selected = viewMode === "single" && graph.id === activeGraph?.id;
                return (
                  <button
                    key={graph.id}
                    type="button"
                    onClick={() => {
                      setViewMode("single");
                      setSelectedId(graph.id);
                      setSelectedNodeKey(null);
                      setConnectingFrom(null);
                    }}
                    className={cn(
                      "flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1 text-2xs transition-colors",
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
                    <span className="max-w-44 truncate">{graph.name}</span>
                  </button>
                );
              })}
            </div>

            {activeGraph && viewMode === "single" ? (
              <div className="flex shrink-0 items-center gap-1.5">
                <Switch
                  size="sm"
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
            ) : null}
          </div>

          {/* 2D Node Graph Canvas (middle-mouse pan, wheel zoom, draggable nodes, typed ports) */}
          <div className="relative min-h-0 flex-1 overflow-hidden">
            {connectingFrom ? (
              <div className="absolute top-2.5 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-card/95 px-3 py-1 text-2xs shadow-md backdrop-blur-xs">
                <span>
                  Click an input pin to wire{" "}
                  <strong className="font-mono text-foreground">{connectingFrom.port}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => setConnectingFrom(null)}
                  className="cursor-pointer text-muted-foreground hover:text-foreground"
                >
                  Cancel
                </button>
              </div>
            ) : null}

            {/* Floating zoom bar */}
            <div className="absolute right-3 bottom-3 z-20 flex items-center gap-0.5 rounded-lg border border-border/70 bg-card/90 p-0.5 text-2xs shadow-sm backdrop-blur-xs">
              <button
                type="button"
                aria-label="Zoom out"
                onClick={() => setZoom((z) => Math.max(0.45, Math.round((z - 0.1) * 100) / 100))}
                className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-fill-hover hover:text-foreground"
              >
                -
              </button>
              <span className="min-w-10 text-center tabular-nums text-muted-foreground">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                aria-label="Zoom in"
                onClick={() => setZoom((z) => Math.min(1.5, Math.round((z + 0.1) * 100) / 100))}
                className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-fill-hover hover:text-foreground"
              >
                +
              </button>
              <button
                type="button"
                aria-label="Reset zoom"
                onClick={() => setZoom(0.92)}
                className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-fill-hover hover:text-foreground"
              >
                <Maximize2Icon className="size-3" />
              </button>
            </div>

            <div
              ref={viewportRef}
              className={cn(
                "scrollbar-gutter-both size-full overflow-auto",
                panning && "cursor-grabbing select-none",
              )}
              style={{
                backgroundImage:
                  "radial-gradient(circle, color-mix(in srgb, var(--border) 55%, transparent) 1px, transparent 1px)",
                backgroundSize: "20px 20px",
              }}
              onWheel={(event) => {
                if (!event.ctrlKey && !event.metaKey) return;
                event.preventDefault();
                const delta = event.deltaY > 0 ? -0.08 : 0.08;
                setZoom((z) => Math.min(1.5, Math.max(0.45, Math.round((z + delta) * 100) / 100)));
              }}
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
              <div
                style={{
                  width: Math.round(canvasWidth * zoom),
                  height: Math.round(canvasHeight * zoom),
                }}
              >
                <div
                  className="relative origin-top-left"
                  style={{
                    width: canvasWidth,
                    height: canvasHeight,
                    transform: `scale(${zoom})`,
                  }}
                >
                  {/* Cubic Bezier noodle wires */}
                  <svg aria-hidden className="pointer-events-none absolute inset-0 size-full">
                    {canvasData.edges.map((item) => {
                      const from = nodeByKey.get(item.fromKey);
                      const to = nodeByKey.get(item.toKey);
                      if (!from || !to) return null;
                      const x1 = from.x - minX + NODE_WIDTH;
                      const y1 = from.y - minY + portYOffset(from.node.kind, item.edge.fromPort);
                      const x2 = to.x - minX;
                      const y2 = to.y - minY + Math.round(NODE_HEIGHT * 0.5);
                      const dx = Math.max(54, Math.abs(x2 - x1) * 0.48);
                      const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
                      const portType: J3GraphPortType =
                        item.edge.portType ??
                        (item.edge.fromPort === "true" || item.edge.fromPort === "false"
                          ? "boolean"
                          : (from.node.outputType ?? NODE_KIND_META[from.node.kind].defaultOut));
                      const isFalseBranch =
                        item.edge.fromPort === "false" || item.edge.branch === "false";
                      const stroke = isFalseBranch
                        ? "var(--muted-foreground)"
                        : PORT_TONE[portType].stroke;
                      const targetSkipped = to.runState?.status === "skipped";
                      return (
                        <g key={item.key} opacity={targetSkipped ? 0.3 : 0.85}>
                          <path
                            d={d}
                            fill="none"
                            stroke={stroke}
                            strokeWidth={2}
                            strokeDasharray={isFalseBranch ? "5 4" : undefined}
                          />
                        </g>
                      );
                    })}
                  </svg>

                  {/* Edge branch pills (true / false / typed label) */}
                  {canvasData.edges.map((item) => {
                    const label =
                      item.edge.fromPort === "true" || item.edge.branch === "true"
                        ? "true"
                        : item.edge.fromPort === "false" || item.edge.branch === "false"
                          ? "false"
                          : null;
                    if (!label) return null;
                    const from = nodeByKey.get(item.fromKey);
                    const to = nodeByKey.get(item.toKey);
                    if (!from || !to) return null;
                    const x1 = from.x - minX + NODE_WIDTH;
                    const y1 = from.y - minY + portYOffset(from.node.kind, item.edge.fromPort);
                    const x2 = to.x - minX;
                    const y2 = to.y - minY + Math.round(NODE_HEIGHT * 0.5);
                    return (
                      <span
                        key={`pill:${item.key}`}
                        className={cn(
                          "pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border px-1.5 py-px font-mono text-2xs font-medium",
                          label === "true"
                            ? "border-success/40 bg-background/95 text-success-foreground"
                            : "border-border bg-background/95 text-muted-foreground",
                        )}
                        style={{ left: (x1 + x2) / 2, top: (y1 + y2) / 2 }}
                      >
                        {label}
                      </span>
                    );
                  })}

                  {/* Draggable DaVinci-style nodes with typed input/output pins */}
                  {canvasData.nodes.map((item) => {
                    const { node, runState } = item;
                    const meta = NODE_KIND_META[node.kind];
                    const Icon = meta.icon;
                    const isSelected = selectedCanvasNode?.key === item.key;
                    const isWaiting = runState?.status === "waiting_approval";
                    const isAgentHub = node.kind === "agent";
                    const isBranch = node.kind === "condition" || node.kind === "gate";
                    const inputType = node.inputType ?? meta.defaultIn;
                    const outputType = node.outputType ?? meta.defaultOut;
                    const summary = summarizeNodeConfig(node);
                    const hasJsonSchema =
                      node.outputType === "json" &&
                      (node.kind === "agent" || node.outputSchema !== undefined);

                    return (
                      <div
                        key={item.key}
                        onPointerDown={(event) => startNodeDrag(event, item)}
                        onPointerMove={(event) => moveNodeDrag(event, item)}
                        onPointerUp={(event) => endNodeDrag(event, item)}
                        className={cn(
                          "group/gnode absolute flex touch-none cursor-grab flex-col justify-between rounded-xl border bg-card/95 px-3 py-2 shadow-sm transition-shadow select-none active:cursor-grabbing",
                          isSelected
                            ? "z-20 border-primary/70 ring-1 ring-primary/40"
                            : isAgentHub
                              ? "z-10 border-primary/40 bg-card"
                              : "z-10 border-border/75 hover:border-border",
                          runState?.status === "running" && "border-info ring-1 ring-info/40",
                          isWaiting && "border-warning ring-1 ring-warning/40",
                          runState?.status === "failed" &&
                            "border-destructive ring-1 ring-destructive/40",
                          runState?.status === "skipped" && "opacity-45",
                        )}
                        style={{
                          left: item.x - minX,
                          top: item.y - minY,
                          width: NODE_WIDTH,
                          minHeight: NODE_HEIGHT,
                        }}
                      >
                        {/* Input pin */}
                        {inputType !== null ? (
                          <button
                            type="button"
                            aria-label={`Connect into ${node.label} (${inputType})`}
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (
                                connectingFrom &&
                                connectingFrom.graphId === item.graphId &&
                                connectingFrom.nodeId !== node.id
                              ) {
                                const src = connectingFrom;
                                setConnectingFrom(null);
                                void connectPorts(item.graphId, src.nodeId, src.port, node.id);
                              }
                            }}
                            className={cn(
                              "absolute top-1/2 -left-2 flex size-3.5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-2 border-background transition-transform hover:scale-125",
                              PORT_TONE[inputType].dot,
                              connectingFrom?.graphId === item.graphId &&
                                connectingFrom.nodeId !== node.id &&
                                "scale-125 ring-2 ring-primary",
                            )}
                          />
                        ) : null}

                        {/* Output pin(s): condition has true + false pins */}
                        {isBranch ? (
                          <>
                            <button
                              type="button"
                              aria-label={`Wire true branch from ${node.label}`}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                setConnectingFrom({
                                  graphId: item.graphId,
                                  nodeId: node.id,
                                  port: "true",
                                });
                              }}
                              className="absolute -right-2 flex size-3.5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-2 border-background bg-success transition-transform hover:scale-125"
                              style={{ top: "34%" }}
                            />
                            <button
                              type="button"
                              aria-label={`Wire false branch from ${node.label}`}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                setConnectingFrom({
                                  graphId: item.graphId,
                                  nodeId: node.id,
                                  port: "false",
                                });
                              }}
                              className="absolute -right-2 flex size-3.5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-2 border-background bg-muted-foreground transition-transform hover:scale-125"
                              style={{ top: "72%" }}
                            />
                          </>
                        ) : (
                          <button
                            type="button"
                            aria-label={`Wire output (${outputType}) from ${node.label}`}
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              setConnectingFrom({
                                graphId: item.graphId,
                                nodeId: node.id,
                                port: "out",
                              });
                            }}
                            className={cn(
                              "absolute top-1/2 -right-2 flex size-3.5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-2 border-background transition-transform hover:scale-125",
                              PORT_TONE[outputType].dot,
                            )}
                          />
                        )}

                        {/* Node header */}
                        <div className="flex items-center gap-1.5">
                          <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-foreground/[0.06]">
                            <Icon className={cn("size-3", meta.tone)} aria-hidden />
                          </span>
                          <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                            {node.label}
                          </span>
                          <span
                            className={cn(
                              "size-2 shrink-0 rounded-full",
                              statusDotClass(runState?.status),
                            )}
                            aria-label={runState?.status ?? "idle"}
                          />
                        </div>

                        {/* Node summary */}
                        {summary ? (
                          <p className="mt-1 line-clamp-2 font-mono text-2xs leading-tight text-muted-foreground">
                            {summary}
                          </p>
                        ) : null}

                        {/* Node type badges */}
                        <div className="mt-1.5 flex items-center justify-between gap-1 text-2xs text-muted-foreground/85">
                          <span className="truncate">{meta.label}</span>
                          <div className="flex shrink-0 items-center gap-1">
                            {hasJsonSchema ? (
                              <span className="rounded bg-info/15 px-1 font-mono text-2xs text-info-foreground">
                                JSON
                              </span>
                            ) : (
                              <span className="rounded bg-foreground/[0.06] px-1 font-mono text-2xs">
                                {outputType}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Inline Approval buttons directly on waiting nodes */}
                        {isWaiting && item.activeRunId ? (
                          <div
                            className="mt-2 flex items-center gap-1 border-t border-warning/30 pt-1.5"
                            onPointerDown={(e) => e.stopPropagation()}
                          >
                            <Button
                              size="xs"
                              className="flex-1"
                              disabled={busy}
                              onClick={() =>
                                void resolveApproval(item.activeRunId!, node.id, "approve")
                              }
                            >
                              <CheckIcon className="size-3" />
                              Approve
                            </Button>
                            <Button
                              size="xs"
                              variant="outline"
                              className="flex-1"
                              disabled={busy}
                              onClick={() =>
                                void resolveApproval(item.activeRunId!, node.id, "reject")
                              }
                            >
                              <XIcon className="size-3" />
                              Reject
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          {/* Bottom Node Inspector Drawer */}
          {selectedCanvasNode && inspectedGraph ? (
            <div className="shrink-0 border-t border-border/70 bg-card/45 px-3.5 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="rounded bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
                    {NODE_KIND_META[selectedCanvasNode.node.kind].label}
                  </span>
                  <span className="truncate text-xs font-medium text-foreground">
                    {selectedCanvasNode.node.label}
                  </span>
                  {viewMode === "unified" ? (
                    <span className="truncate text-2xs text-muted-foreground">
                      · {selectedCanvasNode.graphName}
                    </span>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {editingLabel !== null || editingDetail !== null || editingJsonOutput !== null ? (
                    <Button size="xs" onClick={() => void saveInspectedNode()}>
                      Save
                    </Button>
                  ) : null}
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label="Delete node"
                    onClick={() => void deleteSelectedNode()}
                  >
                    <Trash2Icon className="size-3.5" />
                  </Button>
                </div>
              </div>

              <div className="mt-2 grid grid-cols-2 gap-2">
                <Input
                  size="compact"
                  aria-label="Node label"
                  value={editingLabel ?? selectedCanvasNode.node.label}
                  onChange={(e) => setEditingLabel(e.target.value)}
                />
                <Input
                  size="compact"
                  aria-label="Node configuration"
                  placeholder={
                    selectedCanvasNode.node.kind === "trigger"
                      ? "Cron (e.g. 0 12 * * *)"
                      : selectedCanvasNode.node.kind === "shell"
                        ? "python3 scripts/..."
                        : selectedCanvasNode.node.kind === "condition"
                          ? "collect.json.items > 0"
                          : selectedCanvasNode.node.kind === "mcp_tool"
                            ? "Tool name (e.g. memo_note)"
                            : selectedCanvasNode.node.kind === "browser"
                              ? "Browser profileId (e.g. canal2)"
                              : "Prompt / config"
                  }
                  value={editingDetail ?? currentDetailValue(selectedCanvasNode.node)}
                  onChange={(e) => setEditingDetail(e.target.value)}
                />
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                {selectedCanvasNode.node.kind === "agent" ? (
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <Switch
                      size="sm"
                      checked={editingJsonOutput ?? selectedCanvasNode.node.outputType === "json"}
                      onCheckedChange={(checked) => setEditingJsonOutput(checked)}
                    />
                    <span>Structured JSON output</span>
                  </label>
                ) : null}
                {outgoingFromSelected.map((edge) => {
                  const target = nodeByKey.get(edge.toKey);
                  return (
                    <span
                      key={edge.key}
                      className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-background/80 px-1.5 py-0.5 font-mono text-2xs"
                    >
                      <span>
                        {edge.edge.fromPort ?? "out"} → {target?.node.label ?? edge.edge.to}
                      </span>
                      <button
                        type="button"
                        aria-label="Disconnect wire"
                        onClick={() => void removeEdge(edge.graphId, edge.edge.id)}
                        className="cursor-pointer text-muted-foreground hover:text-destructive"
                      >
                        <Link2OffIcon className="size-3" />
                      </button>
                    </span>
                  );
                })}
                {runs.length > 0 && viewMode === "single" ? (
                  <span className="ms-auto tabular-nums">
                    Last run: {runs[0]?.status} ·{" "}
                    {runs[0] ? <RelativeTime timestamp={runs[0].startedAt} /> : null}
                  </span>
                ) : null}
              </div>

              {selectedCanvasNode.runState?.output !== undefined ? (
                <pre className="mt-2 max-h-24 overflow-auto rounded-lg border border-border/60 bg-background/90 p-2 font-mono text-2xs text-foreground/85">
                  {JSON.stringify(selectedCanvasNode.runState.output, null, 2)}
                </pre>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
