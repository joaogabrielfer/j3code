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

import { useBrowserDefaults } from "~/browser/browserDefaults";
import {
  ArrowRight,
  CalendarClockIcon,
  CheckIcon,
  ChevronDownIcon,
  CpuIcon,
  FileTextIcon,
  GitBranchIcon,
  GitForkIcon,
  Globe2,
  HistoryIcon,
  InboxIcon,
  Link2OffIcon,
  ListTreeIcon,
  PlayIcon,
  Plug2Icon,
  PlusIcon,
  RobotIcon,
  ShieldCheckIcon,
  SlidersHorizontal,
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
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";
import { j3Api } from "../j3Api";
import { runJ3, useJ3Workspace } from "../j3Store";
import { useJ3Query } from "../useJ3Query";
import { InfiniteCanvas, type InfiniteCanvasBounds } from "./InfiniteCanvas";
import type { J3PaneProps } from "./J3PluginSurface";
import { PaneHeader } from "./PaneParts";

const NODE_WIDTH = 236;
const NODE_HEIGHT = 86;
const COL_STEP = 308;
const ROW_STEP = 128;
const BAND_GAP = 96;
const DRAG_THRESHOLD = 3;
const DRAWER_HEIGHT_KEY = "j3:graphs:drawer-height";
const DEFAULT_DRAWER_HEIGHT = 232;
const MIN_DRAWER_HEIGHT = 124;
const MAX_DRAWER_HEIGHT = 540;

let localIdSeq = 0;
function nextLocalId(prefix: string): string {
  localIdSeq += 1;
  return `${prefix}_${localIdSeq}_${Math.random().toString(36).slice(2, 6)}`;
}

/** Parses a shell command line into argv tokens while respecting single and double quotes. */
function parseShellArgv(raw: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escape = false;
  for (const ch of raw.trim()) {
    if (escape) {
      current += ch;
      escape = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escape = true;
      continue;
    }
    if (quote !== null) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) args.push(current);
  return args;
}

function formatShellArgv(argv: ReadonlyArray<unknown>): string {
  return argv
    .map((part) => {
      const s = String(part);
      return /\s|["']/.test(s) ? JSON.stringify(s) : s;
    })
    .join(" ");
}

function readStoredDrawerHeight(): number {
  try {
    const raw = window.localStorage.getItem(DRAWER_HEIGHT_KEY);
    const parsed = raw ? Number(raw) : NaN;
    if (Number.isFinite(parsed)) {
      return Math.min(MAX_DRAWER_HEIGHT, Math.max(MIN_DRAWER_HEIGHT, parsed));
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_DRAWER_HEIGHT;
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
  inbox_notify: {
    label: "Notify Inbox",
    icon: InboxIcon,
    tone: "text-warning-foreground",
    defaultIn: "json",
    defaultOut: "signal",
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
  "inbox_notify",
  "artifact_publish",
];

const SUPPORTED_MCP_TOOLS = [
  "inbox_ping_user",
  "memo_note",
  "queue_add",
  "artifact_create",
  "channel_post",
] as const;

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

function summarizeNodeConfig(
  node: J3GraphNode,
  bots: ReadonlyArray<{ readonly id: string; readonly name: string }>,
): string {
  const cfg = node.config;
  if (node.kind === "trigger") {
    const cron = typeof cfg.cron === "string" ? cfg.cron : null;
    const tz = typeof cfg.timezone === "string" ? cfg.timezone : null;
    const kind = typeof cfg.triggerKind === "string" ? cfg.triggerKind : "manual";
    return cron ? `${cron}${tz ? ` · ${tz}` : ""}` : kind;
  }
  if (node.kind === "shell") {
    if (Array.isArray(cfg.argv)) return formatShellArgv(cfg.argv);
    if (typeof cfg.command === "string") return cfg.command;
  }
  if (node.kind === "tool") {
    if (Array.isArray(cfg.command)) return formatShellArgv(cfg.command);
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
    const rawTarget = typeof cfg.agentId === "string" ? cfg.agentId : "";
    const resolvedName = rawTarget
      ? (bots.find((bot) => bot.id === rawTarget)?.name ?? rawTarget)
      : "";
    const target = resolvedName ? `@${resolvedName} · ` : "";
    const prompt = typeof cfg.promptTemplate === "string" ? cfg.promptTemplate : "Wake agent";
    return `${target}${prompt}`;
  }
  if (node.kind === "human_approval") {
    if (typeof cfg.prompt === "string" && cfg.prompt) return cfg.prompt;
    if (typeof cfg.title === "string" && cfg.title) return cfg.title;
  }
  if (node.kind === "inbox_notify") {
    const title = typeof cfg.title === "string" ? cfg.title : "";
    const body =
      typeof cfg.body === "string" ? cfg.body : ((cfg.summary as string | undefined) ?? "");
    return title || body || "Ping Inbox";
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
  readonly bandOffsetY: number;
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
    const startY = ((maxColHeight - colNodes.length) * ROW_STEP) / 2;
    colNodes.forEach((node, rowIdx) => {
      const key = `${graph.id}:${node.id}`;
      const local = localPositions[key];
      const localX = local?.x ?? node.position?.x ?? col * COL_STEP;
      const localY = local?.y ?? node.position?.y ?? Math.round(startY + rowIdx * ROW_STEP);
      nodes.push({
        key,
        graphId: graph.id,
        graphName: graph.name,
        node,
        x: localX,
        y: offsetY + localY,
        bandOffsetY: offsetY,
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

function layoutUnifiedGraphs(
  graphs: ReadonlyArray<J3Graph>,
  localPositions: Record<string, { readonly x: number; readonly y: number }>,
): { readonly nodes: ReadonlyArray<CanvasNode>; readonly edges: ReadonlyArray<CanvasEdge> } {
  const nodes: CanvasNode[] = [];
  const edges: CanvasEdge[] = [];
  let cursorY = 0;

  for (const graph of graphs) {
    const raw = layoutSingleGraph(graph, null, localPositions, 0);
    if (raw.nodes.length === 0) continue;
    const minLocalY = Math.min(...raw.nodes.map((n) => n.y));
    const bandOffsetY = cursorY - minLocalY;
    let maxY = cursorY + NODE_HEIGHT;

    for (const item of raw.nodes) {
      const shiftedY = item.y + bandOffsetY;
      nodes.push({
        ...item,
        y: shiftedY,
        bandOffsetY,
      });
      if (shiftedY + NODE_HEIGHT > maxY) maxY = shiftedY + NODE_HEIGHT;
    }

    for (const edge of raw.edges) {
      edges.push(edge);
    }
    cursorY = maxY + BAND_GAP;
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

interface NodeDraft {
  readonly label: string;
  readonly config: Record<string, unknown>;
  readonly outputType: J3GraphPortType | undefined;
  readonly outputSchemaText: string;
}

function createNodeDraft(node: J3GraphNode): NodeDraft {
  return {
    label: node.label,
    config: { ...node.config },
    outputType: node.outputType,
    outputSchemaText: node.outputSchema ? JSON.stringify(node.outputSchema, null, 2) : "",
  };
}

interface OrderedPipelineStep {
  readonly node: J3GraphNode;
  readonly stepIndex: number;
  readonly incoming: ReadonlyArray<J3GraphEdge>;
  readonly outgoing: ReadonlyArray<J3GraphEdge>;
}

/** Orders graph nodes topologically into a readable pipeline step list. */
function orderGraphSteps(graph: J3Graph): ReadonlyArray<OrderedPipelineStep> {
  const nodeIds = new Set(graph.nodes.map((node) => node.id));
  const rank = new Map<string, number>();
  const outgoing = new Map<string, J3GraphEdge[]>();
  const incoming = new Map<string, J3GraphEdge[]>();
  const indegree = new Map<string, number>();
  const sourceOrder = new Map<string, number>();

  graph.nodes.forEach((node, idx) => {
    rank.set(node.id, 0);
    outgoing.set(node.id, []);
    incoming.set(node.id, []);
    indegree.set(node.id, 0);
    sourceOrder.set(node.id, idx);
  });

  for (const edge of graph.edges) {
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to) || edge.from === edge.to) continue;
    outgoing.get(edge.from)?.push(edge);
    incoming.get(edge.to)?.push(edge);
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
  }

  const queue = graph.nodes.filter((n) => (indegree.get(n.id) ?? 0) === 0).map((n) => n.id);
  while (queue.length > 0) {
    const id = queue.shift()!;
    const currentRank = rank.get(id) ?? 0;
    for (const edge of outgoing.get(id) ?? []) {
      const nextId = edge.to;
      if (currentRank + 1 > (rank.get(nextId) ?? 0)) rank.set(nextId, currentRank + 1);
      const remaining = (indegree.get(nextId) ?? 0) - 1;
      indegree.set(nextId, remaining);
      if (remaining === 0) queue.push(nextId);
    }
  }

  const sorted = [...graph.nodes].toSorted((a, b) => {
    const rankDiff = (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0);
    if (rankDiff !== 0) return rankDiff;
    const xDiff = (a.position?.x ?? 0) - (b.position?.x ?? 0);
    if (xDiff !== 0) return xDiff;
    const yDiff = (a.position?.y ?? 0) - (b.position?.y ?? 0);
    if (yDiff !== 0) return yDiff;
    return (sourceOrder.get(a.id) ?? 0) - (sourceOrder.get(b.id) ?? 0);
  });

  return sorted.map((node, index) => ({
    node,
    stepIndex: index + 1,
    incoming: incoming.get(node.id) ?? [],
    outgoing: outgoing.get(node.id) ?? [],
  }));
}

function edgePortLabel(edge: J3GraphEdge): string | null {
  if (edge.fromPort === "true" || edge.branch === "true") return "true";
  if (edge.fromPort === "false" || edge.branch === "false") return "false";
  if (edge.portType) return edge.portType;
  if (edge.fromPort && edge.fromPort !== "out") return edge.fromPort;
  return null;
}

function NodeInspectorFields(props: {
  readonly node: J3GraphNode;
  readonly draft: NodeDraft;
  readonly runState: J3GraphNodeRunState | undefined;
  readonly outgoingEdges: ReadonlyArray<{
    readonly edge: J3GraphEdge;
    readonly graphId: string;
    readonly targetLabel: string;
  }>;
  readonly bots: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly browserProfiles: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly onPatchDraft: (updater: (prev: NodeDraft) => NodeDraft) => void;
  readonly onRemoveEdge: (graphId: string, edgeId: string) => void;
}) {
  const {
    node,
    draft,
    runState,
    outgoingEdges,
    bots,
    browserProfiles,
    onPatchDraft,
    onRemoveEdge,
  } = props;

  return (
    <div className="flex flex-col gap-2.5">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
          <span>Label</span>
          <Input
            size="compact"
            value={draft.label}
            onChange={(e) => onPatchDraft((prev) => ({ ...prev, label: e.target.value }))}
          />
        </label>

        {node.kind === "trigger" ? (
          <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
            <span>Trigger type</span>
            <select
              aria-label="Trigger type"
              value={String(draft.config.triggerKind ?? "cron")}
              onChange={(e) =>
                onPatchDraft((prev) => ({
                  ...prev,
                  config: { ...prev.config, triggerKind: e.target.value },
                }))
              }
              className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <option value="cron">Cron schedule</option>
              <option value="manual">Manual</option>
              <option value="webhook">Webhook</option>
            </select>
          </label>
        ) : null}

        {node.kind === "agent" ? (
          <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
            <span>Target agent</span>
            <select
              aria-label="Target agent"
              value={String(draft.config.agentId ?? "")}
              onChange={(e) =>
                onPatchDraft((prev) => ({
                  ...prev,
                  config: { ...prev.config, agentId: e.target.value || undefined },
                }))
              }
              className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <option value="">Graph default agent</option>
              {bots.map((bot) => (
                <option key={bot.id} value={bot.id}>
                  @{bot.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        {node.kind === "browser" ? (
          <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
            <span>Browser profile</span>
            <select
              aria-label="Browser profile"
              value={String(draft.config.profileId ?? "")}
              onChange={(e) =>
                onPatchDraft((prev) => ({
                  ...prev,
                  config: { ...prev.config, profileId: e.target.value || undefined },
                }))
              }
              className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <option value="">Agent default</option>
              {browserProfiles.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name} ({profile.id})
                </option>
              ))}
            </select>
          </label>
        ) : null}

        {node.kind === "mcp_tool" ? (
          <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
            <span>MCP tool</span>
            <select
              aria-label="MCP tool"
              value={String(draft.config.toolName ?? "inbox_ping_user")}
              onChange={(e) =>
                onPatchDraft((prev) => ({
                  ...prev,
                  config: { ...prev.config, toolName: e.target.value },
                }))
              }
              className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {SUPPORTED_MCP_TOOLS.map((toolName) => (
                <option key={toolName} value={toolName}>
                  {toolName}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        {node.kind === "inbox_notify" ? (
          <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
            <span>Severity</span>
            <select
              aria-label="Notification severity"
              value={String(draft.config.severity ?? "info")}
              onChange={(e) =>
                onPatchDraft((prev) => ({
                  ...prev,
                  config: { ...prev.config, severity: e.target.value },
                }))
              }
              className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <option value="info">Info</option>
              <option value="attention">Attention</option>
            </select>
          </label>
        ) : null}
      </div>

      {node.kind === "trigger" ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
            <span>Cron (5-field)</span>
            <Input
              size="compact"
              spellCheck={false}
              placeholder="0 12 * * *"
              value={String(draft.config.cron ?? "")}
              onChange={(e) =>
                onPatchDraft((prev) => ({
                  ...prev,
                  config: { ...prev.config, cron: e.target.value },
                }))
              }
            />
          </label>
          <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
            <span>Timezone</span>
            <Input
              size="compact"
              spellCheck={false}
              placeholder="America/Recife"
              value={String(draft.config.timezone ?? "America/Recife")}
              onChange={(e) =>
                onPatchDraft((prev) => ({
                  ...prev,
                  config: { ...prev.config, timezone: e.target.value },
                }))
              }
            />
          </label>
        </div>
      ) : null}

      {node.kind === "shell" || node.kind === "tool" ? (
        <div className="flex flex-col gap-2">
          <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
            <span>Command &amp; args (supports quotes &amp; {"{{node.json.field}}"})</span>
            <textarea
              rows={2}
              spellCheck={false}
              value={
                Array.isArray(draft.config.argv)
                  ? formatShellArgv(draft.config.argv)
                  : Array.isArray(draft.config.command)
                    ? formatShellArgv(draft.config.command)
                    : String(draft.config.command ?? "")
              }
              onChange={(e) => {
                const parsed = parseShellArgv(e.target.value);
                const key = node.kind === "tool" ? "command" : "argv";
                onPatchDraft((prev) => ({
                  ...prev,
                  config: { ...prev.config, [key]: parsed },
                }));
              }}
              className="w-full resize-y rounded-lg border border-border bg-background p-2 font-mono text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            />
          </label>
          <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
            <span>Working directory (optional)</span>
            <Input
              size="compact"
              spellCheck={false}
              placeholder="/path/to/project"
              value={String(draft.config.cwd ?? "")}
              onChange={(e) =>
                onPatchDraft((prev) => ({
                  ...prev,
                  config: { ...prev.config, cwd: e.target.value || undefined },
                }))
              }
            />
          </label>
        </div>
      ) : null}

      {node.kind === "condition" || node.kind === "gate" ? (
        <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
          <span>Condition expression (e.g. collect.json.items &gt; 0)</span>
          <textarea
            rows={2}
            spellCheck={false}
            value={String(
              draft.config.expr ?? draft.config.predicate ?? draft.config.expression ?? "",
            )}
            onChange={(e) =>
              onPatchDraft((prev) => ({
                ...prev,
                config: { ...prev.config, expr: e.target.value },
              }))
            }
            className="w-full resize-y rounded-lg border border-border bg-background p-2 font-mono text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
          />
        </label>
      ) : null}

      {node.kind === "mcp_tool" ? (
        <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
          <span>Tool arguments (JSON, supports {"{{node.field}}"})</span>
          <textarea
            rows={3}
            spellCheck={false}
            value={
              typeof draft.config.args === "string"
                ? draft.config.args
                : JSON.stringify(draft.config.args ?? {}, null, 2)
            }
            onChange={(e) => {
              const raw = e.target.value;
              let nextArgs: unknown = raw;
              try {
                nextArgs = JSON.parse(raw);
              } catch {
                // keep raw string until valid JSON
              }
              onPatchDraft((prev) => ({
                ...prev,
                config: { ...prev.config, args: nextArgs },
              }));
            }}
            className="w-full resize-y rounded-lg border border-border bg-background p-2 font-mono text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
          />
        </label>
      ) : null}

      {node.kind === "browser" ? (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
              <span>URL</span>
              <Input
                size="compact"
                spellCheck={false}
                placeholder="https://www.tiktok.com/tiktokstudio/upload"
                value={String(draft.config.url ?? "")}
                onChange={(e) =>
                  onPatchDraft((prev) => ({
                    ...prev,
                    config: { ...prev.config, url: e.target.value },
                  }))
                }
              />
            </label>
            <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
              <span>Action</span>
              <select
                aria-label="Browser action"
                value={String(draft.config.action ?? "open")}
                onChange={(e) =>
                  onPatchDraft((prev) => ({
                    ...prev,
                    config: { ...prev.config, action: e.target.value },
                  }))
                }
                className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <option value="open">Open</option>
                <option value="snapshot">Snapshot</option>
                <option value="extract">Extract</option>
                <option value="upload">Upload</option>
                <option value="script">Script</option>
              </select>
            </label>
          </div>
          <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
            <span>Script or CLI command (optional, required for Script action)</span>
            <textarea
              rows={2}
              spellCheck={false}
              placeholder="python3 scripts/browser_task.py --url {{url}}"
              value={
                typeof draft.config.script === "string"
                  ? draft.config.script
                  : Array.isArray(draft.config.command)
                    ? formatShellArgv(draft.config.command)
                    : String(draft.config.command ?? "")
              }
              onChange={(e) => {
                const val = e.target.value;
                onPatchDraft((prev) => ({
                  ...prev,
                  config:
                    String(prev.config.action ?? "") === "script"
                      ? { ...prev.config, script: val || undefined }
                      : {
                          ...prev.config,
                          command: val.trim() ? parseShellArgv(val) : undefined,
                        },
                }));
              }}
              className="w-full resize-y rounded-lg border border-border bg-background p-2 font-mono text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            />
          </label>
        </div>
      ) : null}

      {node.kind === "agent" ? (
        <div className="flex flex-col gap-2">
          <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
            <span>Prompt template</span>
            <textarea
              rows={3}
              value={String(draft.config.promptTemplate ?? "")}
              onChange={(e) =>
                onPatchDraft((prev) => ({
                  ...prev,
                  config: { ...prev.config, promptTemplate: e.target.value },
                }))
              }
              className="w-full resize-y rounded-lg border border-border bg-background p-2 text-xs leading-relaxed text-foreground outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            />
          </label>
          <div className="flex items-center gap-3">
            <label className="flex cursor-pointer items-center gap-1.5 text-2xs text-muted-foreground">
              <Switch
                size="sm"
                aria-label="Structured JSON output"
                checked={draft.outputType === "json"}
                onCheckedChange={(checked) =>
                  onPatchDraft((prev) => ({
                    ...prev,
                    outputType: checked ? "json" : "text",
                  }))
                }
              />
              <span>Structured JSON output</span>
            </label>
          </div>
          {draft.outputType === "json" ? (
            <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
              <span>Output JSON schema (field → type)</span>
              <textarea
                rows={2}
                spellCheck={false}
                placeholder='{"summary": "string", "shouldAlert": "boolean"}'
                value={draft.outputSchemaText}
                onChange={(e) =>
                  onPatchDraft((prev) => ({ ...prev, outputSchemaText: e.target.value }))
                }
                className="w-full resize-y rounded-lg border border-border bg-background p-2 font-mono text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              />
            </label>
          ) : null}
        </div>
      ) : null}

      {node.kind === "human_approval" ? (
        <div className="flex flex-col gap-2">
          <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
            <span>Approval prompt</span>
            <textarea
              rows={2}
              value={String(draft.config.prompt ?? draft.config.title ?? "")}
              onChange={(e) =>
                onPatchDraft((prev) => ({
                  ...prev,
                  config: {
                    ...prev.config,
                    prompt: e.target.value,
                    title: e.target.value,
                  },
                }))
              }
              className="w-full resize-y rounded-lg border border-border bg-background p-2 text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            />
          </label>
        </div>
      ) : null}

      {node.kind === "inbox_notify" ? (
        <div className="flex flex-col gap-2">
          <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
            <span>Notification title</span>
            <Input
              size="compact"
              value={String(draft.config.title ?? "")}
              onChange={(e) =>
                onPatchDraft((prev) => ({
                  ...prev,
                  config: { ...prev.config, title: e.target.value },
                }))
              }
            />
          </label>
          <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
            <span>Message body (supports {"{{node.json.field}}"})</span>
            <textarea
              rows={2}
              value={String(draft.config.body ?? "")}
              onChange={(e) =>
                onPatchDraft((prev) => ({
                  ...prev,
                  config: { ...prev.config, body: e.target.value },
                }))
              }
              className="w-full resize-y rounded-lg border border-border bg-background p-2 text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            />
          </label>
        </div>
      ) : null}

      {node.kind === "artifact_publish" ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
            <span>Artifact slug</span>
            <Input
              size="compact"
              spellCheck={false}
              value={String(draft.config.slug ?? "")}
              onChange={(e) =>
                onPatchDraft((prev) => ({
                  ...prev,
                  config: { ...prev.config, slug: e.target.value },
                }))
              }
            />
          </label>
          <label className="flex flex-col gap-1 text-2xs text-muted-foreground">
            <span>Artifact title</span>
            <Input
              size="compact"
              value={String(draft.config.title ?? "")}
              onChange={(e) =>
                onPatchDraft((prev) => ({
                  ...prev,
                  config: { ...prev.config, title: e.target.value },
                }))
              }
            />
          </label>
        </div>
      ) : null}

      {outgoingEdges.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {outgoingEdges.map((item) => (
            <span
              key={item.edge.id}
              className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-background/80 px-1.5 py-0.5 font-mono text-2xs text-muted-foreground"
            >
              <span>
                {item.edge.fromPort ?? "out"} → {item.targetLabel}
              </span>
              <button
                type="button"
                aria-label="Disconnect wire"
                onClick={() => onRemoveEdge(item.graphId, item.edge.id)}
                className="cursor-pointer hover:text-destructive"
              >
                <Link2OffIcon className="size-3" />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {runState?.error ? (
        <p
          role="alert"
          className="rounded-lg bg-destructive/10 p-2 font-mono text-2xs text-destructive"
        >
          {runState.error}
        </p>
      ) : null}
      {runState?.output !== undefined ? (
        <pre className="max-h-36 overflow-auto rounded-lg border border-border/60 bg-background/90 p-2 font-mono text-2xs text-foreground/85">
          {JSON.stringify(runState.output, null, 2)}
        </pre>
      ) : null}
    </div>
  );
}

export function GraphsPane(props: J3PaneProps) {
  const { channelId, visible } = props;
  const isNarrow = useMediaQuery("max-md");
  const [layoutModeOverride, setLayoutModeOverride] = useState<"list" | "canvas" | null>(null);
  const layoutMode: "list" | "canvas" = layoutModeOverride ?? (isNarrow ? "list" : "canvas");
  const [expandedStepKey, setExpandedStepKey] = useState<string | null>(null);
  const agentId = channelId.startsWith("thread_") ? channelId.slice("thread_".length) : null;
  const bots = useJ3Workspace((state) => state.workspace.bots);
  const browserProfiles = useBrowserDefaults().profiles;

  const graphsQuery = useJ3Query("graphs:all", () => j3Api.listGraphs(), { visible });
  // Deterministic createdAt/id order so saving a dragged node position never reorders Hub bands.
  const allGraphs = [...(graphsQuery.data ?? [])].toSorted(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
  const [scopeMode, setScopeMode] = useState<"agent" | "all">("agent");
  const agentScopedGraphs = agentId
    ? allGraphs.filter(
        (g) =>
          g.agentId === agentId ||
          g.nodes.some((n) => n.kind === "agent" && n.config.agentId === agentId),
      )
    : allGraphs;
  const graphs = agentId !== null && scopeMode === "agent" ? agentScopedGraphs : allGraphs;
  const [viewMode, setViewMode] = useState<"single" | "unified">("single");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedNodeKey, setSelectedNodeKey] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [drawerTab, setDrawerTab] = useState<"inspector" | "runs">("inspector");
  const [drawerHeight, setDrawerHeight] = useState<number>(readStoredDrawerHeight);
  const [connectingFrom, setConnectingFrom] = useState<{
    readonly graphId: string;
    readonly nodeId: string;
    readonly port: string;
    readonly portType: J3GraphPortType;
  } | null>(null);
  const [localPositions, setLocalPositions] = useState<
    Record<string, { readonly x: number; readonly y: number }>
  >({});
  const [busy, setBusy] = useState(false);
  const [liveStatus, setLiveStatus] = useState("");
  const [draftForKey, setDraftForKey] = useState<{
    readonly key: string;
    readonly draft: NodeDraft;
  } | null>(null);

  const splitterRef = useRef<{ pointerId: number; startY: number; startHeight: number } | null>(
    null,
  );
  const dragNode = useRef<{
    key: string;
    graphId: string;
    nodeId: string;
    startX: number;
    startY: number;
    origLocalX: number;
    origLocalY: number;
    zoom: number;
    moved: boolean;
  } | null>(null);

  const activeGraph = graphs.find((g) => g.id === selectedId) ?? graphs[0] ?? null;

  const runsQuery = useJ3Query(
    `graph-runs:${activeGraph?.id ?? "none"}`,
    () => (activeGraph ? j3Api.listGraphRuns(activeGraph.id, 12) : Promise.resolve([])),
    {
      visible: visible && activeGraph !== null && (layoutMode === "list" || viewMode === "single"),
      everyMs: 3_000,
    },
  );
  const runs = runsQuery.data ?? [];
  const activeRun: J3GraphRun | null =
    (selectedRunId ? runs.find((r) => r.id === selectedRunId) : null) ?? runs[0] ?? null;

  const canvasData =
    viewMode === "unified"
      ? layoutUnifiedGraphs(graphs, localPositions)
      : activeGraph
        ? layoutSingleGraph(activeGraph, activeRun, localPositions)
        : { nodes: [], edges: [] };

  const nodeByKey = new Map(canvasData.nodes.map((item) => [item.key, item]));
  const selectedCanvasNode =
    (selectedNodeKey ? nodeByKey.get(selectedNodeKey) : null) ?? canvasData.nodes[0] ?? null;
  const inspectedGraph = selectedCanvasNode
    ? (graphs.find((g) => g.id === selectedCanvasNode.graphId) ?? activeGraph)
    : activeGraph;

  const currentDraft: NodeDraft | null = selectedCanvasNode
    ? draftForKey?.key === selectedCanvasNode.key
      ? draftForKey.draft
      : createNodeDraft(selectedCanvasNode.node)
    : null;
  const draftDirty =
    selectedCanvasNode !== null &&
    draftForKey !== null &&
    draftForKey.key === selectedCanvasNode.key;

  const patchDraft = (updater: (prev: NodeDraft) => NodeDraft) => {
    if (!selectedCanvasNode || !currentDraft) return;
    setDraftForKey({ key: selectedCanvasNode.key, draft: updater(currentDraft) });
  };

  const contentBounds: InfiniteCanvasBounds | null =
    canvasData.nodes.length === 0
      ? null
      : {
          minX: Math.min(...canvasData.nodes.map((n) => n.x)),
          minY: Math.min(...canvasData.nodes.map((n) => n.y)),
          maxX: Math.max(...canvasData.nodes.map((n) => n.x + NODE_WIDTH)),
          maxY: Math.max(...canvasData.nodes.map((n) => n.y + NODE_HEIGHT)),
        };

  const svgMinX = (contentBounds?.minX ?? 0) - 260;
  const svgMinY = (contentBounds?.minY ?? 0) - 260;
  const svgWidth = Math.max(960, (contentBounds?.maxX ?? 600) - svgMinX + 260);
  const svgHeight = Math.max(640, (contentBounds?.maxY ?? 400) - svgMinY + 260);

  const createQuickRoutine = async () => {
    setBusy(true);
    try {
      const created = await j3Api.createGraph({
        agentId,
        name: "New routine graph",
        description: "Cron trigger -> Python script -> Condition -> Notify Inbox",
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
            id: "notify",
            kind: "inbox_notify",
            label: "Ping Inbox",
            inputType: "boolean",
            outputType: "signal",
            config: {
              title: "Daily metrics update",
              body: "Collected {{collect.json.items}} items.",
              severity: "info",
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
            to: "notify",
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
            ? { argv: ["python3", "script.py"], cwd: "" }
            : kind === "condition"
              ? { expr: "ok == true" }
              : kind === "mcp_tool"
                ? { toolName: "inbox_ping_user", args: { summary: "Routine alert" } }
                : kind === "browser"
                  ? {
                      profileId: browserProfiles[0]?.id ?? "default",
                      action: "open",
                      url: "https://www.tiktok.com",
                    }
                  : kind === "agent"
                    ? { agentId: agentId ?? undefined, promptTemplate: "Handle routine input" }
                    : kind === "human_approval"
                      ? {
                          prompt: "Approve next step?",
                          title: "Approve next step?",
                          description: "",
                        }
                      : kind === "inbox_notify"
                        ? {
                            title: "Routine notification",
                            body: "Step completed cleanly.",
                            severity: "info",
                          }
                        : kind === "artifact_publish"
                          ? { slug: "routine-output", title: "Routine Output" }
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
            ...(prevNode.kind === "condition" ? { branch: "true" } : {}),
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
    setDraftForKey(null);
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
    setDraftForKey(null);
    await graphsQuery.reload();
  };

  const saveInspectedNode = async () => {
    if (!selectedCanvasNode || !inspectedGraph || !currentDraft) return;
    const node = selectedCanvasNode.node;
    let parsedOutputSchema: Record<string, string> | undefined = node.outputSchema;
    if (node.kind === "agent") {
      const trimmed = currentDraft.outputSchemaText.trim();
      if (!trimmed) {
        parsedOutputSchema = undefined;
      } else {
        try {
          const parsed = JSON.parse(trimmed) as unknown;
          if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            throw new Error("Schema must be a JSON object of field -> type.");
          }
          parsedOutputSchema = Object.fromEntries(
            Object.entries(parsed as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
          );
        } catch (error) {
          toastManager.add({
            type: "error",
            title: "Invalid JSON output schema",
            description: error instanceof Error ? error.message : String(error),
          });
          return;
        }
      }
    }

    const nextConfig: Record<string, unknown> = { ...currentDraft.config };
    if (node.kind === "human_approval") {
      const prompt = String(nextConfig.prompt ?? nextConfig.title ?? node.label);
      nextConfig.prompt = prompt;
      nextConfig.title = prompt;
    }

    const nextNodes = inspectedGraph.nodes.map((candidate) =>
      candidate.id === node.id
        ? {
            ...candidate,
            label: currentDraft.label.trim() || candidate.label,
            ...(currentDraft.outputType ? { outputType: currentDraft.outputType } : {}),
            ...(parsedOutputSchema !== undefined ? { outputSchema: parsedOutputSchema } : {}),
            config: nextConfig,
          }
        : candidate,
    );
    await runJ3("Could not save node", () =>
      j3Api.updateGraph({ id: inspectedGraph.id, nodes: nextNodes }),
    );
    setDraftForKey(null);
    await graphsQuery.reload();
  };

  const triggerRun = async (graph: J3Graph) => {
    setBusy(true);
    setLiveStatus(`Running ${graph.name}...`);
    try {
      const run = await runJ3("Graph run failed", () =>
        j3Api.runGraph(graph.id, { triggerKind: "manual" }),
      );
      if (run) {
        setSelectedRunId(run.id);
        setLiveStatus(`${graph.name} finished with status ${run.status}.`);
      }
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
      const run = await runJ3("Could not resolve approval", () =>
        j3Api.resolveGraphApproval(runId, { nodeId, decision }),
      );
      if (run) setLiveStatus(`Approval ${decision}d; run status is ${run.status}.`);
      await runsQuery.reload();
    } finally {
      setBusy(false);
    }
  };

  const startNodeDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    item: CanvasNode,
    zoom: number,
  ) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragNode.current = {
      key: item.key,
      graphId: item.graphId,
      nodeId: item.node.id,
      startX: event.clientX,
      startY: event.clientY,
      origLocalX: item.x,
      origLocalY: item.y - item.bandOffsetY,
      zoom,
      moved: false,
    };
  };

  const moveNodeDrag = (event: ReactPointerEvent<HTMLDivElement>, item: CanvasNode) => {
    const active = dragNode.current;
    if (!active || active.key !== item.key) return;
    const dx = (event.clientX - active.startX) / active.zoom;
    const dy = (event.clientY - active.startY) / active.zoom;
    if (!active.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    active.moved = true;
    const nextX = Math.round(active.origLocalX + dx);
    const nextY = Math.round(active.origLocalY + dy);
    setLocalPositions((prev) => ({ ...prev, [item.key]: { x: nextX, y: nextY } }));
  };

  const endNodeDrag = (event: ReactPointerEvent<HTMLDivElement>, item: CanvasNode) => {
    const active = dragNode.current;
    dragNode.current = null;
    if (!active || active.key !== item.key) return;
    if (!active.moved) {
      setSelectedNodeKey(item.key);
      setDraftForKey(null);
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

  const startSplitterDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    splitterRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight: drawerHeight,
    };
  };

  const moveSplitterDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = splitterRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const delta = active.startY - event.clientY;
    const next = Math.min(
      MAX_DRAWER_HEIGHT,
      Math.max(MIN_DRAWER_HEIGHT, active.startHeight + delta),
    );
    setDrawerHeight(next);
  };

  const endSplitterDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (splitterRef.current?.pointerId !== event.pointerId) return;
    splitterRef.current = null;
    try {
      window.localStorage.setItem(DRAWER_HEIGHT_KEY, String(drawerHeight));
    } catch {
      // ignore
    }
  };

  const outgoingFromSelected = selectedCanvasNode
    ? canvasData.edges.filter((e) => e.fromKey === selectedCanvasNode.key)
    : [];
  const pipelineSteps = activeGraph ? orderGraphSteps(activeGraph) : [];
  const pipelineNodeById = activeGraph
    ? new Map(activeGraph.nodes.map((node) => [node.id, node]))
    : new Map<string, J3GraphNode>();

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <span role="status" aria-live="polite" className="sr-only">
        {liveStatus}
      </span>

      <PaneHeader>
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none]">
          {/* Compact List | Canvas view mode toggle */}
          <div
            role="radiogroup"
            aria-label="Routine view mode"
            className="relative grid shrink-0 grid-cols-2 items-center rounded-md bg-foreground/[0.06] p-0.5 ring-1 ring-inset ring-foreground/[0.07]"
          >
            <span
              aria-hidden
              className={cn(
                "pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 w-[calc(50%-2px)] rounded-sm bg-background/95 shadow-xs ring-1 ring-foreground/[0.08] transition-transform duration-150 ease-out motion-reduce:transition-none",
                layoutMode === "canvas" && "translate-x-full",
              )}
            />
            <button
              type="button"
              role="radio"
              aria-checked={layoutMode === "list"}
              onClick={() => setLayoutModeOverride("list")}
              className={cn(
                "relative z-10 flex h-5 cursor-pointer items-center justify-center gap-1 rounded-sm px-2 text-2xs font-medium outline-none transition-colors",
                layoutMode === "list"
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <ListTreeIcon className="size-3" />
              List
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={layoutMode === "canvas"}
              onClick={() => setLayoutModeOverride("canvas")}
              className={cn(
                "relative z-10 flex h-5 cursor-pointer items-center justify-center gap-1 rounded-sm px-2 text-2xs font-medium outline-none transition-colors",
                layoutMode === "canvas"
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <GitBranchIcon className="size-3" />
              Canvas
            </button>
          </div>

          {agentId !== null ? (
            <div
              role="radiogroup"
              aria-label="Graph agent scope"
              className="flex shrink-0 items-center rounded-md bg-foreground/[0.06] p-0.5 ring-1 ring-inset ring-foreground/[0.07]"
            >
              <button
                type="button"
                role="radio"
                aria-checked={scopeMode === "agent"}
                onClick={() => {
                  setScopeMode("agent");
                  setSelectedId(null);
                  setSelectedNodeKey(null);
                  setExpandedStepKey(null);
                  setConfirmDeleteId(null);
                }}
                className={cn(
                  "flex h-5 cursor-pointer items-center justify-center rounded-sm px-2 text-2xs font-medium outline-none transition-colors",
                  scopeMode === "agent"
                    ? "bg-background/95 text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                This agent ({agentScopedGraphs.length})
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={scopeMode === "all"}
                onClick={() => {
                  setScopeMode("all");
                  setSelectedId(null);
                  setSelectedNodeKey(null);
                  setExpandedStepKey(null);
                  setConfirmDeleteId(null);
                }}
                className={cn(
                  "flex h-5 cursor-pointer items-center justify-center rounded-sm px-2 text-2xs font-medium outline-none transition-colors",
                  scopeMode === "all"
                    ? "bg-background/95 text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                All ({allGraphs.length})
              </button>
            </div>
          ) : null}

          {layoutMode === "canvas" ? (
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
                Single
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
                Hub ({graphs.length})
              </button>
            </div>
          ) : null}
        </div>

        <div className="ms-auto flex shrink-0 items-center gap-1">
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
            onClick={() => void createQuickRoutine()}
          >
            <PlusIcon className="size-3" />
            New
          </Button>
        </div>
      </PaneHeader>

      {graphsQuery.loading && graphs.length === 0 ? (
        <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
          Loading routines...
        </div>
      ) : graphs.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <GitBranchIcon className="size-7 text-muted-foreground/40" />
          <div className="flex flex-col gap-1">
            <p className="text-sm font-medium text-foreground">No routines yet</p>
            <p className="max-w-xs text-xs text-muted-foreground">
              Automate triggers, scripts, and checks for this agent.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button size="sm" disabled={busy} onClick={() => void createQuickRoutine()}>
              <PlusIcon className="size-3.5" />
              New routine
            </Button>
            {agentId !== null && scopeMode === "agent" && allGraphs.length > 0 ? (
              <Button size="sm" variant="outline" onClick={() => setScopeMode("all")}>
                View all ({allGraphs.length})
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Top toolbar: routine selector strip + active controls */}
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border/60 px-3 py-1.5 sm:flex-nowrap">
            <div className="flex min-w-28 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
              {graphs.map((graph) => {
                const selected =
                  (layoutMode === "list" || viewMode === "single") && graph.id === activeGraph?.id;
                return (
                  <button
                    key={graph.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      if (layoutMode === "canvas") setViewMode("single");
                      setSelectedId(graph.id);
                      setSelectedRunId(null);
                      setSelectedNodeKey(null);
                      setExpandedStepKey(null);
                      setDraftForKey(null);
                      setConnectingFrom(null);
                    }}
                    className={cn(
                      "flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-2xs transition-colors sm:px-2 sm:py-1",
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

            {layoutMode === "canvas" && activeGraph && viewMode === "single" ? (
              <div className="flex shrink-0 items-center gap-1.5">
                <Switch
                  size="sm"
                  aria-label={`Enable schedule for ${activeGraph.name}`}
                  checked={activeGraph.enabled}
                  onCheckedChange={(checked) => void toggleEnabled(activeGraph, checked)}
                />
                <Button size="xs" disabled={busy} onClick={() => void triggerRun(activeGraph)}>
                  <PlayIcon className="size-3" />
                  Run
                </Button>
                {confirmDeleteId === activeGraph.id ? (
                  <div className="flex items-center gap-1">
                    <Button
                      size="xs"
                      variant="destructive"
                      onClick={() => {
                        setConfirmDeleteId(null);
                        void removeGraph(activeGraph);
                      }}
                    >
                      Delete?
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      onClick={() => setConfirmDeleteId(null)}
                    >
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={`Delete ${activeGraph.name}`}
                    onClick={() => setConfirmDeleteId(activeGraph.id)}
                  >
                    <Trash2Icon className="size-3.5" />
                  </Button>
                )}
              </div>
            ) : null}
          </div>

          {layoutMode === "list" && activeGraph ? (
            <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-4">
              <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
                {/* Routine summary & primary one-tap controls */}
                <section className="flex flex-col gap-3 rounded-2xl border border-border/80 bg-card/85 p-3.5 shadow-xs">
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="truncate text-sm font-semibold text-foreground">
                          {activeGraph.name}
                        </h2>
                        <span className="rounded-full bg-foreground/[0.06] px-2 py-0.5 text-2xs font-medium text-muted-foreground tabular-nums">
                          {pipelineSteps.length} {pipelineSteps.length === 1 ? "step" : "steps"}
                        </span>
                      </div>
                      {activeGraph.description ? (
                        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                          {activeGraph.description}
                        </p>
                      ) : null}
                    </div>
                    <label className="flex shrink-0 cursor-pointer items-center gap-2 text-2xs font-medium text-muted-foreground">
                      <span className="hidden sm:inline">
                        {activeGraph.enabled ? "Enabled" : "Paused"}
                      </span>
                      <Switch
                        size="sm"
                        aria-label={`Enable schedule for ${activeGraph.name}`}
                        checked={activeGraph.enabled}
                        onCheckedChange={(checked) => void toggleEnabled(activeGraph, checked)}
                      />
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 border-t border-border/50 pt-2.5">
                    <Button
                      size={isNarrow ? "sm-touch" : "sm"}
                      disabled={busy}
                      onClick={() => void triggerRun(activeGraph)}
                    >
                      <PlayIcon className="size-3.5" />
                      Run now
                    </Button>
                    {activeRun ? (
                      <span
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-2xs font-medium",
                          activeRun.status === "succeeded"
                            ? "bg-success/15 text-success-foreground"
                            : activeRun.status === "waiting_approval"
                              ? "bg-warning/15 text-warning-foreground"
                              : activeRun.status === "failed"
                                ? "bg-destructive/15 text-destructive"
                                : "bg-info/15 text-info-foreground",
                        )}
                      >
                        <span
                          aria-hidden
                          className={cn(
                            "size-1.5 rounded-full",
                            statusDotClass(
                              activeRun.status === "waiting_approval"
                                ? "waiting_approval"
                                : activeRun.status === "failed"
                                  ? "failed"
                                  : activeRun.status === "succeeded"
                                    ? "succeeded"
                                    : "running",
                            ),
                          )}
                        />
                        <span>{activeRun.status.replaceAll("_", " ")}</span>
                        <span className="opacity-75">
                          · <RelativeTime timestamp={activeRun.startedAt} />
                        </span>
                      </span>
                    ) : (
                      <span className="text-2xs text-muted-foreground">No runs yet</span>
                    )}
                    <div className="ms-auto flex shrink-0 items-center gap-1">
                      {confirmDeleteId === activeGraph.id ? (
                        <>
                          <Button
                            size="xs"
                            variant="destructive"
                            onClick={() => {
                              setConfirmDeleteId(null);
                              void removeGraph(activeGraph);
                            }}
                          >
                            Delete?
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost-muted"
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            Cancel
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label={`Delete ${activeGraph.name}`}
                          onClick={() => setConfirmDeleteId(activeGraph.id)}
                        >
                          <Trash2Icon className="size-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>
                </section>

                {/* Vertical pipeline step list */}
                <section aria-label="Pipeline steps" className="flex flex-col">
                  {pipelineSteps.map((step, idx) => {
                    const { node, stepIndex, incoming, outgoing } = step;
                    const stepKey = `${activeGraph.id}:${node.id}`;
                    const meta = NODE_KIND_META[node.kind];
                    const Icon = meta.icon;
                    const runState = activeRun?.nodeStates[node.id];
                    const isWaiting = runState?.status === "waiting_approval";
                    const isExpanded = expandedStepKey === stepKey;
                    const summary = summarizeNodeConfig(node, bots);
                    const stepDraft = isExpanded
                      ? draftForKey?.key === stepKey
                        ? draftForKey.draft
                        : createNodeDraft(node)
                      : null;
                    const stepDraftDirty =
                      isExpanded && draftForKey !== null && draftForKey.key === stepKey;
                    const incomingLabels = incoming
                      .map((edge) => edgePortLabel(edge))
                      .filter((value): value is string => value !== null);

                    return (
                      <div key={stepKey} className="flex flex-col">
                        {idx > 0 ? (
                          <div className="flex items-center gap-2 py-1 ps-5">
                            <span aria-hidden className="h-5 w-px bg-border" />
                            {incomingLabels.length > 0 ? (
                              <div className="flex flex-wrap items-center gap-1">
                                {[...new Set(incomingLabels)].map((portLabel) => (
                                  <span
                                    key={portLabel}
                                    className={cn(
                                      "rounded-full border px-1.5 py-px font-mono text-2xs font-medium",
                                      portLabel === "true"
                                        ? "border-success/40 bg-success/10 text-success-foreground"
                                        : portLabel === "false"
                                          ? "border-border bg-muted text-muted-foreground"
                                          : "border-border/70 bg-background text-muted-foreground",
                                    )}
                                  >
                                    {portLabel}
                                  </span>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        ) : null}

                        <div
                          className={cn(
                            "overflow-hidden rounded-xl border bg-card/90 shadow-xs transition-colors",
                            isWaiting
                              ? "border-warning/60 ring-1 ring-warning/30"
                              : runState?.status === "failed"
                                ? "border-destructive/60"
                                : runState?.status === "running"
                                  ? "border-info/60"
                                  : isExpanded
                                    ? "border-primary/55 ring-1 ring-primary/25"
                                    : "border-border/80",
                            runState?.status === "skipped" && "opacity-60",
                          )}
                        >
                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            onClick={() => {
                              setSelectedNodeKey(stepKey);
                              setExpandedStepKey((prev) => (prev === stepKey ? null : stepKey));
                              setDraftForKey(null);
                            }}
                            className="flex min-h-14 w-full cursor-pointer items-start gap-2.5 p-3 text-left outline-none transition-colors hover:bg-fill-hover/40"
                          >
                            <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-foreground/[0.07] font-mono text-2xs font-semibold text-muted-foreground tabular-nums">
                              {stepIndex}
                            </span>
                            <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-foreground/[0.05]">
                              <Icon className={cn("size-4", meta.tone)} aria-hidden />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-sm font-semibold break-words text-foreground">
                                  {node.label}
                                </span>
                                <span className="rounded-md bg-foreground/[0.06] px-1.5 py-0.5 text-2xs font-medium text-muted-foreground">
                                  {meta.label}
                                </span>
                                {runState ? (
                                  <span
                                    className={cn(
                                      "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-2xs font-medium",
                                      runState.status === "succeeded"
                                        ? "bg-success/15 text-success-foreground"
                                        : runState.status === "waiting_approval"
                                          ? "bg-warning/15 text-warning-foreground"
                                          : runState.status === "failed"
                                            ? "bg-destructive/15 text-destructive"
                                            : "bg-info/15 text-info-foreground",
                                    )}
                                  >
                                    <span
                                      aria-hidden
                                      className={cn(
                                        "size-1.5 rounded-full",
                                        statusDotClass(runState.status),
                                      )}
                                    />
                                    {runState.status.replaceAll("_", " ")}
                                  </span>
                                ) : null}
                              </div>
                              {summary ? (
                                <p className="mt-1 line-clamp-2 font-mono text-2xs leading-relaxed break-words text-muted-foreground">
                                  {summary}
                                </p>
                              ) : null}
                              {outgoing.length > 1 ||
                              outgoing.some(
                                (edge) =>
                                  edge.fromPort === "true" ||
                                  edge.fromPort === "false" ||
                                  edge.branch === "true" ||
                                  edge.branch === "false",
                              ) ? (
                                <div className="mt-1.5 flex flex-wrap items-center gap-1">
                                  {outgoing.map((edge) => {
                                    const label = edgePortLabel(edge) ?? "next";
                                    const targetLabel =
                                      pipelineNodeById.get(edge.to)?.label ?? edge.to;
                                    return (
                                      <span
                                        key={edge.id}
                                        className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/80 px-1.5 py-0.5 font-mono text-2xs text-muted-foreground"
                                      >
                                        <span
                                          className={cn(
                                            label === "true" && "text-success-foreground",
                                          )}
                                        >
                                          {label}
                                        </span>
                                        <ArrowRight className="size-2.5" />
                                        <span className="max-w-28 truncate">{targetLabel}</span>
                                      </span>
                                    );
                                  })}
                                </div>
                              ) : null}
                            </div>
                            <ChevronDownIcon
                              className={cn(
                                "mt-1.5 size-4 shrink-0 text-muted-foreground transition-transform duration-150",
                                isExpanded && "rotate-180",
                              )}
                            />
                          </button>

                          {isWaiting && activeRun ? (
                            <div className="flex flex-wrap items-center gap-2 border-t border-warning/35 bg-warning/8 px-3 py-2.5">
                              <Button
                                size={isNarrow ? "sm-touch" : "xs"}
                                disabled={busy}
                                onClick={() =>
                                  void resolveApproval(activeRun.id, node.id, "approve")
                                }
                              >
                                <CheckIcon className="size-3.5" />
                                Approve
                              </Button>
                              <Button
                                size={isNarrow ? "sm-touch" : "xs"}
                                variant="outline"
                                disabled={busy}
                                onClick={() =>
                                  void resolveApproval(activeRun.id, node.id, "reject")
                                }
                              >
                                <XIcon className="size-3.5" />
                                Reject
                              </Button>
                            </div>
                          ) : null}

                          {!isExpanded && runState?.error ? (
                            <p
                              role="alert"
                              className="border-t border-destructive/25 bg-destructive/8 px-3 py-2 font-mono text-2xs text-destructive"
                            >
                              {runState.error}
                            </p>
                          ) : null}

                          {isExpanded && stepDraft ? (
                            <div className="flex flex-col gap-3 border-t border-border/60 bg-background/55 p-3">
                              <NodeInspectorFields
                                node={node}
                                draft={stepDraft}
                                runState={runState}
                                outgoingEdges={outgoing.map((edge) => ({
                                  edge,
                                  graphId: activeGraph.id,
                                  targetLabel: pipelineNodeById.get(edge.to)?.label ?? edge.to,
                                }))}
                                bots={bots}
                                browserProfiles={browserProfiles}
                                onPatchDraft={patchDraft}
                                onRemoveEdge={(gId, eId) => void removeEdge(gId, eId)}
                              />
                              <div className="flex items-center gap-2 border-t border-border/50 pt-2.5">
                                {stepDraftDirty ? (
                                  <Button
                                    size={isNarrow ? "sm-touch" : "xs"}
                                    onClick={() => void saveInspectedNode()}
                                  >
                                    Save step
                                  </Button>
                                ) : (
                                  <span className="text-2xs text-muted-foreground">
                                    Tap fields above to edit step config
                                  </span>
                                )}
                                <Button
                                  size={isNarrow ? "sm-touch" : "xs"}
                                  variant="ghost-muted"
                                  className="ms-auto"
                                  onClick={() => {
                                    setExpandedStepKey(null);
                                    void deleteSelectedNode();
                                  }}
                                >
                                  <Trash2Icon className="size-3.5" />
                                  Delete
                                </Button>
                              </div>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </section>

                {/* Recent runs switcher */}
                {runs.length > 0 ? (
                  <section className="flex flex-col gap-2 pt-2">
                    <h3 className="flex items-center gap-1.5 px-0.5 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                      <HistoryIcon className="size-3.5" />
                      Recent runs · {runs.length}
                    </h3>
                    <ul className="flex flex-col gap-1.5">
                      {runs.map((run) => {
                        const isPicked = activeRun?.id === run.id;
                        return (
                          <li key={run.id}>
                            <button
                              type="button"
                              onClick={() => setSelectedRunId(run.id)}
                              className={cn(
                                "flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-colors",
                                isPicked
                                  ? "border-border bg-card text-foreground shadow-xs"
                                  : "border-transparent bg-card/45 text-muted-foreground hover:bg-card/80 hover:text-foreground",
                              )}
                            >
                              <span
                                className={cn(
                                  "size-2 shrink-0 rounded-full",
                                  statusDotClass(
                                    run.status === "waiting_approval"
                                      ? "waiting_approval"
                                      : run.status === "failed"
                                        ? "failed"
                                        : run.status === "succeeded"
                                          ? "succeeded"
                                          : "running",
                                  ),
                                )}
                              />
                              <span className="font-medium">{run.status.replaceAll("_", " ")}</span>
                              <span className="text-2xs text-muted-foreground">
                                · {run.triggerKind}
                              </span>
                              <span className="ms-auto text-2xs text-muted-foreground tabular-nums">
                                <RelativeTime timestamp={run.startedAt} />
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ) : null}

                <div aria-hidden className="h-[calc(env(safe-area-inset-bottom)+0px)] shrink-0" />
              </div>
            </div>
          ) : (
            <>
              {/* Endless 2D Infinite Canvas */}
              <InfiniteCanvas
                className="touch-none"
                contentBounds={contentBounds}
                onKeyDown={(event) => {
                  if (event.key === "Escape") setConnectingFrom(null);
                }}
                overlay={
                  connectingFrom ? (
                    <div className="absolute top-2.5 left-1/2 z-30 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-card/95 px-3 py-1 text-2xs shadow-md backdrop-blur-xs">
                      <span className="min-w-0 truncate">
                        Wiring{" "}
                        <strong className="font-mono text-foreground">{connectingFrom.port}</strong>{" "}
                        ({connectingFrom.portType}): click an input pin
                      </span>
                      <button
                        type="button"
                        onClick={() => setConnectingFrom(null)}
                        className="shrink-0 cursor-pointer text-muted-foreground hover:text-foreground"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : null
                }
              >
                {(camera) => {
                  const compactLod = camera.zoom < 0.6;
                  return (
                    <>
                      {/* Cubic Bezier noodle wires */}
                      <svg
                        aria-hidden
                        className="pointer-events-none absolute"
                        style={{ left: svgMinX, top: svgMinY, width: svgWidth, height: svgHeight }}
                      >
                        {canvasData.edges.map((item) => {
                          const from = nodeByKey.get(item.fromKey);
                          const to = nodeByKey.get(item.toKey);
                          if (!from || !to) return null;
                          const x1 = from.x - svgMinX + NODE_WIDTH;
                          const y1 =
                            from.y - svgMinY + portYOffset(from.node.kind, item.edge.fromPort);
                          const x2 = to.x - svgMinX;
                          const y2 = to.y - svgMinY + Math.round(NODE_HEIGHT * 0.5);
                          const dx = Math.max(54, Math.abs(x2 - x1) * 0.48);
                          const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
                          const portType: J3GraphPortType =
                            item.edge.portType ??
                            (item.edge.fromPort === "true" || item.edge.fromPort === "false"
                              ? "boolean"
                              : (from.node.outputType ??
                                NODE_KIND_META[from.node.kind].defaultOut));
                          const isFalseBranch =
                            item.edge.fromPort === "false" || item.edge.branch === "false";
                          const stroke = isFalseBranch
                            ? "var(--muted-foreground)"
                            : PORT_TONE[portType].stroke;
                          const targetSkipped = to.runState?.status === "skipped";
                          return (
                            <g key={item.key} opacity={targetSkipped ? 0.3 : 0.88}>
                              <path
                                d={d}
                                fill="none"
                                stroke={stroke}
                                strokeWidth={Math.max(2, 2 / Math.max(0.45, camera.zoom))}
                                strokeDasharray={isFalseBranch ? "6 4" : undefined}
                              />
                            </g>
                          );
                        })}
                      </svg>

                      {/* Edge branch pills */}
                      {!compactLod
                        ? canvasData.edges.map((item) => {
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
                            const x1 = from.x + NODE_WIDTH;
                            const y1 = from.y + portYOffset(from.node.kind, item.edge.fromPort);
                            const x2 = to.x;
                            const y2 = to.y + Math.round(NODE_HEIGHT * 0.5);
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
                          })
                        : null}

                      {/* Draggable DaVinci-style nodes */}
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
                        const summary = summarizeNodeConfig(node, bots);
                        const hasJsonSchema =
                          node.outputType === "json" &&
                          (node.kind === "agent" || node.outputSchema !== undefined);
                        const canConnectTarget =
                          connectingFrom !== null &&
                          connectingFrom.graphId === item.graphId &&
                          connectingFrom.nodeId !== node.id;

                        return (
                          <div
                            key={item.key}
                            role="button"
                            tabIndex={0}
                            aria-label={`${meta.label}: ${node.label}${runState ? ` (${runState.status})` : ""}`}
                            onPointerDown={(event) => startNodeDrag(event, item, camera.zoom)}
                            onPointerMove={(event) => moveNodeDrag(event, item)}
                            onPointerUp={(event) => endNodeDrag(event, item)}
                            onKeyDown={(event) => {
                              if (event.target !== event.currentTarget) return;
                              if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                setSelectedNodeKey(item.key);
                                setDraftForKey(null);
                                return;
                              }
                              const step = event.shiftKey ? 40 : 16;
                              let nx: number | null = null;
                              let ny: number | null = null;
                              if (event.key === "ArrowLeft") {
                                nx = item.x - step;
                                ny = item.y - item.bandOffsetY;
                              } else if (event.key === "ArrowRight") {
                                nx = item.x + step;
                                ny = item.y - item.bandOffsetY;
                              } else if (event.key === "ArrowUp") {
                                nx = item.x;
                                ny = item.y - item.bandOffsetY - step;
                              } else if (event.key === "ArrowDown") {
                                nx = item.x;
                                ny = item.y - item.bandOffsetY + step;
                              }
                              if (nx !== null && ny !== null) {
                                event.preventDefault();
                                setLocalPositions((prev) => ({
                                  ...prev,
                                  [item.key]: { x: nx, y: ny },
                                }));
                                void persistNodePosition(item.graphId, node.id, nx, ny).finally(
                                  () =>
                                    setLocalPositions((prev) => {
                                      const next = { ...prev };
                                      delete next[item.key];
                                      return next;
                                    }),
                                );
                              }
                            }}
                            className={cn(
                              "group/gnode absolute flex touch-none cursor-grab flex-col justify-between rounded-xl border bg-card/95 px-3 py-2 shadow-sm transition-shadow select-none outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:cursor-grabbing",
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
                              left: item.x,
                              top: item.y,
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
                                  if (canConnectTarget && connectingFrom) {
                                    const src = connectingFrom;
                                    setConnectingFrom(null);
                                    void connectPorts(item.graphId, src.nodeId, src.port, node.id);
                                  }
                                }}
                                className={cn(
                                  "absolute top-1/2 -left-2 flex size-3.5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-2 border-background transition-transform hover:scale-125",
                                  PORT_TONE[inputType].dot,
                                  canConnectTarget && "scale-125 ring-2 ring-primary",
                                )}
                              />
                            ) : null}

                            {/* Output pin(s) */}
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
                                      portType: "boolean",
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
                                      portType: "boolean",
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
                                    portType: outputType,
                                  });
                                }}
                                className={cn(
                                  "absolute top-1/2 -right-2 flex size-3.5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-2 border-background transition-transform hover:scale-125",
                                  PORT_TONE[outputType].dot,
                                )}
                              />
                            )}

                            <div className="flex items-center gap-1.5">
                              <span
                                className={cn(
                                  "flex shrink-0 items-center justify-center rounded-md bg-foreground/[0.06]",
                                  compactLod ? "size-7" : "size-5",
                                )}
                              >
                                <Icon
                                  className={cn(compactLod ? "size-4" : "size-3", meta.tone)}
                                  aria-hidden
                                />
                              </span>
                              <span
                                className={cn(
                                  "min-w-0 flex-1 font-medium text-foreground",
                                  compactLod
                                    ? "line-clamp-2 text-sm leading-snug font-semibold"
                                    : "truncate text-xs",
                                )}
                              >
                                {node.label}
                              </span>
                              <span
                                role="img"
                                aria-label={`Status: ${runState?.status ?? "idle"}`}
                                className={cn(
                                  "shrink-0 rounded-full",
                                  compactLod ? "size-3" : "size-2",
                                  statusDotClass(runState?.status),
                                )}
                              />
                            </div>

                            {!compactLod && summary ? (
                              <p className="mt-1 line-clamp-2 font-mono text-2xs leading-tight text-muted-foreground">
                                {summary}
                              </p>
                            ) : null}

                            {!compactLod ? (
                              <div className="mt-1.5 flex items-center justify-between gap-1 text-2xs text-muted-foreground/85">
                                <span className="truncate">{meta.label}</span>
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
                            ) : null}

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
                    </>
                  );
                }}
              </InfiniteCanvas>

              {/* Draggable DaVinci-style horizontal divider */}
              <div
                role="separator"
                aria-orientation="horizontal"
                aria-label="Resize node inspector"
                onPointerDown={startSplitterDrag}
                onPointerMove={moveSplitterDrag}
                onPointerUp={endSplitterDrag}
                onDoubleClick={() => setDrawerHeight(DEFAULT_DRAWER_HEIGHT)}
                className="group relative flex h-2 shrink-0 touch-none cursor-row-resize items-center justify-center border-t border-border/70 bg-card/60 transition-colors hover:bg-accent/50 pointer-coarse:h-3"
              >
                <span className="h-0.5 w-8 rounded-full bg-border group-hover:bg-muted-foreground/60" />
              </div>

              {/* Resizable Bottom Drawer: Node Inspector | Run History */}
              <div
                className="flex max-h-[45%] shrink-0 flex-col overflow-hidden bg-card/45 sm:max-h-[60%]"
                style={{ height: drawerHeight }}
              >
                <div className="flex shrink-0 items-center gap-2 border-b border-border/50 px-3.5 py-1.5">
                  <div
                    role="tablist"
                    aria-label="Graph drawer views"
                    className="flex items-center gap-1"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={drawerTab === "inspector"}
                      onClick={() => setDrawerTab("inspector")}
                      className={cn(
                        "flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-2xs font-medium transition-colors",
                        drawerTab === "inspector"
                          ? "bg-foreground/[0.08] text-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <SlidersHorizontal className="size-3" />
                      Inspector
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={drawerTab === "runs"}
                      onClick={() => setDrawerTab("runs")}
                      className={cn(
                        "flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-2xs font-medium transition-colors",
                        drawerTab === "runs"
                          ? "bg-foreground/[0.08] text-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <HistoryIcon className="size-3" />
                      Runs
                      {runs.length > 0 ? (
                        <span className="tabular-nums opacity-70">{runs.length}</span>
                      ) : null}
                    </button>
                  </div>

                  {drawerTab === "inspector" && selectedCanvasNode ? (
                    <>
                      <span className="hidden rounded bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-2xs text-muted-foreground sm:inline">
                        {NODE_KIND_META[selectedCanvasNode.node.kind].label}
                      </span>
                      <span className="min-w-0 truncate text-xs font-medium text-foreground">
                        {selectedCanvasNode.node.label}
                      </span>
                      <div className="ms-auto flex shrink-0 items-center gap-1">
                        {draftDirty ? (
                          <Button size="xs" onClick={() => void saveInspectedNode()}>
                            Save
                          </Button>
                        ) : null}
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label="Delete selected node"
                          onClick={() => void deleteSelectedNode()}
                        >
                          <Trash2Icon className="size-3.5" />
                        </Button>
                      </div>
                    </>
                  ) : null}
                </div>

                <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-3.5 py-2.5">
                  {drawerTab === "runs" ? (
                    runs.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        No runs yet. Click Run to execute this graph and inspect per-node outputs
                        here.
                      </p>
                    ) : (
                      <ul className="flex flex-col gap-1.5">
                        {runs.map((run) => {
                          const isPicked = activeRun?.id === run.id;
                          return (
                            <li key={run.id}>
                              <button
                                type="button"
                                onClick={() => setSelectedRunId(run.id)}
                                className={cn(
                                  "flex w-full cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors",
                                  isPicked
                                    ? "border-border bg-card text-foreground"
                                    : "border-transparent bg-background/50 text-muted-foreground hover:bg-card/70 hover:text-foreground",
                                )}
                              >
                                <span
                                  className={cn(
                                    "size-2 shrink-0 rounded-full",
                                    statusDotClass(
                                      run.status === "waiting_approval"
                                        ? "waiting_approval"
                                        : run.status === "failed"
                                          ? "failed"
                                          : run.status === "succeeded"
                                            ? "succeeded"
                                            : "running",
                                    ),
                                  )}
                                />
                                <span className="font-medium">{run.status}</span>
                                <span className="text-2xs text-muted-foreground">
                                  · {run.triggerKind}
                                </span>
                                <span className="ms-auto text-2xs text-muted-foreground tabular-nums">
                                  <RelativeTime timestamp={run.startedAt} />
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )
                  ) : selectedCanvasNode && currentDraft ? (
                    <NodeInspectorFields
                      node={selectedCanvasNode.node}
                      draft={currentDraft}
                      runState={selectedCanvasNode.runState}
                      outgoingEdges={outgoingFromSelected.map((edge) => ({
                        edge: edge.edge,
                        graphId: edge.graphId,
                        targetLabel: nodeByKey.get(edge.toKey)?.node.label ?? edge.edge.to,
                      }))}
                      bots={bots}
                      browserProfiles={browserProfiles}
                      onPatchDraft={patchDraft}
                      onRemoveEdge={(gId, eId) => void removeEdge(gId, eId)}
                    />
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Select a node on the canvas to inspect or edit it.
                    </p>
                  )}
                  <div aria-hidden className="h-[calc(env(safe-area-inset-bottom)+0px)] shrink-0" />
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
