// oxlint-disable effecttsgo/deterministic-keys effecttsgo/node-builtin-import effecttsgo/global-date-in-effect effecttsgo/global-json-in-effect effecttsgo/global-fetch-in-effect effecttsgo/effect-fn-opportunity unicorn/require-post-message-target-origin -- J3 graph executor persists/runs argv nodes and posts via channels.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  CommandId,
  J3OperationError,
  MessageId,
  ProjectId,
  ThreadId,
  type J3CreateGraphInput,
  type J3Graph,
  type J3GraphEdge,
  type J3GraphKind,
  type J3GraphNode,
  type J3GraphNodeRunState,
  type J3GraphRun,
  type J3GraphRunStatus,
  type J3UpdateGraphInput,
} from "@t3tools/contracts";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { ArtifactService } from "./ArtifactService.ts";
import { ChannelOrchestratorService } from "./ChannelOrchestratorService.ts";
import { InboxActivityService } from "./InboxActivityService.ts";
import { J3Database } from "./persistence/J3Database.ts";

export type J3GraphPatch = Omit<J3UpdateGraphInput, "id">;

export interface GraphServiceShape {
  readonly listGraphs: (filter?: {
    readonly agentId?: string;
    readonly projectId?: string;
  }) => Effect.Effect<ReadonlyArray<J3Graph>, J3OperationError>;
  readonly getGraph: (id: string) => Effect.Effect<J3Graph | null, J3OperationError>;
  readonly createGraph: (input: J3CreateGraphInput) => Effect.Effect<J3Graph, J3OperationError>;
  readonly updateGraph: (
    id: string,
    patch: J3GraphPatch,
  ) => Effect.Effect<J3Graph, J3OperationError>;
  readonly deleteGraph: (id: string) => Effect.Effect<void, J3OperationError>;
  readonly listRuns: (
    graphId: string,
    limit?: number,
  ) => Effect.Effect<ReadonlyArray<J3GraphRun>, J3OperationError>;
  readonly getRun: (runId: string) => Effect.Effect<J3GraphRun | null, J3OperationError>;
  readonly runGraph: (
    graphId: string,
    options?: {
      readonly triggerKind?: string;
      readonly input?: Readonly<Record<string, unknown>>;
    },
  ) => Effect.Effect<J3GraphRun, J3OperationError>;
  readonly resolveApproval: (
    runId: string,
    nodeId: string,
    decision: "approve" | "reject",
    note?: string,
  ) => Effect.Effect<J3GraphRun, J3OperationError>;
}

export class GraphService extends Context.Service<GraphService, GraphServiceShape>()(
  "j3/GraphService",
) {}

interface GraphRow {
  readonly id: string;
  readonly agent_id: string | null;
  readonly project_id: string | null;
  readonly name: string;
  readonly description: string;
  readonly enabled: number;
  readonly kind: J3GraphKind;
  readonly nodes_json: string;
  readonly edges_json: string;
  readonly created_at: string;
  readonly updated_at: string;
}

interface RunRow {
  readonly id: string;
  readonly graph_id: string;
  readonly trigger_kind: string;
  readonly status: J3GraphRunStatus;
  readonly node_states_json: string;
  readonly context_json: string;
  readonly started_at: string;
  readonly finished_at: string | null;
  readonly error: string | null;
}

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isJ3OperationError = Schema.is(J3OperationError);

const parseJsonArray = <A>(json: string): ReadonlyArray<A> => {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? (parsed as ReadonlyArray<A>) : [];
  } catch {
    return [];
  }
};

const parseJsonRecord = (json: string): Record<string, unknown> => {
  try {
    const parsed = JSON.parse(json) as unknown;
    return isPlainRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const mapGraphRow = (row: GraphRow): J3Graph => ({
  id: row.id,
  agentId: row.agent_id,
  projectId: row.project_id,
  name: row.name,
  description: row.description,
  enabled: row.enabled === 1,
  kind: row.kind,
  nodes: [...parseJsonArray<J3GraphNode>(row.nodes_json)],
  edges: [...parseJsonArray<J3GraphEdge>(row.edges_json)],
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const mapRunRow = (row: RunRow): J3GraphRun => ({
  id: row.id,
  graphId: row.graph_id,
  triggerKind: row.trigger_kind,
  status: row.status,
  nodeStates: parseJsonRecord(row.node_states_json) as Record<string, J3GraphNodeRunState>,
  context: parseJsonRecord(row.context_json),
  startedAt: row.started_at,
  finishedAt: row.finished_at,
  error: row.error,
});

const toOpError = (prefix: string) => (cause: unknown) =>
  new J3OperationError({
    message: `${prefix}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

const validateTopology = (
  nodes: ReadonlyArray<J3GraphNode>,
  edges: ReadonlyArray<J3GraphEdge>,
): J3OperationError | null => {
  const ids = new Set<string>();
  for (const node of nodes) {
    if (ids.has(node.id)) {
      return new J3OperationError({ message: `Duplicate graph node id: ${node.id}` });
    }
    ids.add(node.id);
  }
  for (const edge of edges) {
    if (!ids.has(edge.from)) {
      return new J3OperationError({
        message: `Graph edge ${edge.id} references unknown source node ${edge.from}`,
      });
    }
    if (!ids.has(edge.to)) {
      return new J3OperationError({
        message: `Graph edge ${edge.id} references unknown target node ${edge.to}`,
      });
    }
  }
  return null;
};

const topologicalOrder = (
  nodes: ReadonlyArray<J3GraphNode>,
  edges: ReadonlyArray<J3GraphEdge>,
): ReadonlyArray<J3GraphNode> | null => {
  const indexById = new Map(nodes.map((node, index) => [node.id, index] as const));
  const indegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const node of nodes) {
    indegree.set(node.id, 0);
    outgoing.set(node.id, []);
  }
  for (const edge of edges) {
    if (!indexById.has(edge.from) || !indexById.has(edge.to)) continue;
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
    outgoing.get(edge.from)!.push(edge.to);
  }
  const ready = nodes
    .filter((node) => (indegree.get(node.id) ?? 0) === 0)
    .map((node) => node.id)
    .sort((a, b) => (indexById.get(a) ?? 0) - (indexById.get(b) ?? 0));
  const result: J3GraphNode[] = [];
  while (ready.length > 0) {
    const id = ready.shift()!;
    const node = nodes[indexById.get(id)!];
    if (node) result.push(node);
    for (const next of outgoing.get(id) ?? []) {
      const remaining = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, remaining);
      if (remaining === 0) {
        ready.push(next);
        ready.sort((a, b) => (indexById.get(a) ?? 0) - (indexById.get(b) ?? 0));
      }
    }
  }
  return result.length === nodes.length ? result : null;
};

const inferGraphKind = (
  nodes: ReadonlyArray<J3GraphNode>,
  edges: ReadonlyArray<J3GraphEdge>,
): J3GraphKind => {
  if (nodes.length === 2 && edges.length === 1) {
    const edge = edges[0]!;
    const from = nodes.find((node) => node.id === edge.from);
    const to = nodes.find((node) => node.id === edge.to);
    if (from?.kind === "trigger" && to?.kind === "agent") return "routine";
  }
  return "graph";
};

const lookupPath = (root: Record<string, unknown>, path: string): unknown => {
  const parts = path
    .split(".")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) return undefined;
  let current: unknown = root;
  for (const part of parts) {
    if (!isPlainRecord(current) || !(part in current)) return undefined;
    current = current[part];
  }
  return current;
};

const resolveGateVariable = (name: string, context: Record<string, unknown>): unknown =>
  lookupPath(context, name.trim());

const parseScalarLiteral = (raw: string): unknown => {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "";
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null") return null;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return trimmed;
};

const parseListLiteral = (raw: string): ReadonlyArray<unknown> => {
  let trimmed = raw.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]") && trimmed.length >= 2) {
    trimmed = trimmed.slice(1, -1);
  }
  const parts: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (const char of trimmed) {
    if (quote !== null) {
      current += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === ",") {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map(parseScalarLiteral);
};

const splitTopLevel = (expression: string, operator: string): ReadonlyArray<string> => {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let quote: string | null = null;
  for (let index = 0; index < expression.length; index += 1) {
    const char = expression[index]!;
    if (quote !== null) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "(") {
      depth += 1;
      continue;
    }
    if (char === ")") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0 && expression.startsWith(operator, index)) {
      parts.push(expression.slice(start, index));
      start = index + operator.length;
      index += operator.length - 1;
    }
  }
  parts.push(expression.slice(start));
  return parts;
};

const valuesEqual = (left: unknown, right: unknown): boolean => {
  if (left === right) return true;
  if (left === null || left === undefined || right === null || right === undefined) return false;
  if ((typeof left === "number" || typeof left === "boolean") && typeof right === "string") {
    return String(left) === right;
  }
  if ((typeof right === "number" || typeof right === "boolean") && typeof left === "string") {
    return String(right) === left;
  }
  return String(left) === String(right);
};

const compareValues = (left: unknown, right: unknown): number => {
  const leftNumber = typeof left === "number" ? left : Number(left);
  const rightNumber = typeof right === "number" ? right : Number(right);
  if (
    left !== null &&
    right !== null &&
    left !== "" &&
    right !== "" &&
    !Number.isNaN(leftNumber) &&
    !Number.isNaN(rightNumber)
  ) {
    return leftNumber - rightNumber;
  }
  return String(left).localeCompare(String(right));
};

const PREDICATE_PATTERN =
  /^\s*([A-Za-z_$][A-Za-z0-9_$.]*)\s*(===|!==|==|!=|>=|<=|>|<|\bin\b)\s*(.+?)\s*$/;

const evaluatePredicate = (expression: string, context: Record<string, unknown>): boolean => {
  const trimmed = expression.trim();
  if (trimmed.length === 0) return true;
  const orParts = splitTopLevel(trimmed, "||");
  if (orParts.length > 1) {
    return orParts.some((part) => evaluatePredicate(part, context));
  }
  const andParts = splitTopLevel(trimmed, "&&");
  if (andParts.length > 1) {
    return andParts.every((part) => evaluatePredicate(part, context));
  }
  const match = PREDICATE_PATTERN.exec(trimmed);
  if (!match) {
    throw new J3OperationError({ message: `Invalid gate expression: ${expression}` });
  }
  const [, leftRaw = "", opRaw = "", rightRaw = ""] = match;
  const left = resolveGateVariable(leftRaw, context);
  const op = opRaw === "===" ? "==" : opRaw === "!==" ? "!=" : opRaw;
  if (op === "in") {
    return parseListLiteral(rightRaw).some((candidate) => valuesEqual(left, candidate));
  }
  const right = parseScalarLiteral(rightRaw);
  switch (op) {
    case "==":
      return valuesEqual(left, right);
    case "!=":
      return !valuesEqual(left, right);
    case ">=":
      return compareValues(left, right) >= 0;
    case "<=":
      return compareValues(left, right) <= 0;
    case ">":
      return compareValues(left, right) > 0;
    case "<":
      return compareValues(left, right) < 0;
    default:
      throw new J3OperationError({ message: `Unsupported gate operator: ${opRaw}` });
  }
};

const evaluateGateNode = (
  node: J3GraphNode,
  context: Record<string, unknown>,
): { readonly matched: boolean; readonly selectedBranches: ReadonlyArray<string> } => {
  const expression = typeof node.config.expression === "string" ? node.config.expression : "";
  const matched = evaluatePredicate(expression, context);
  const selected = new Set<string>();
  selected.add(matched ? "true" : "false");
  if (isPlainRecord(node.config.branches)) {
    for (const [branchName, branchExpression] of Object.entries(node.config.branches)) {
      if (typeof branchExpression !== "string") continue;
      if (evaluatePredicate(branchExpression, context)) selected.add(branchName);
    }
  }
  return { matched, selectedBranches: [...selected] };
};

const applyOutputToContext = (
  context: Record<string, unknown>,
  nodeId: string,
  output: unknown,
): void => {
  context[nodeId] = output;
  if (isPlainRecord(output)) {
    for (const [key, value] of Object.entries(output)) {
      if (key !== nodeId) context[key] = value;
    }
  }
};

const renderTemplate = (template: string, context: Record<string, unknown>): string =>
  template.replace(/\{\{\s*([A-Za-z0-9_$.[\]'"]+)\s*\}\}/g, (_match, key: string) => {
    const value = resolveGateVariable(key, context);
    if (value === undefined || value === null) return "";
    if (typeof value === "string") return value;
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    return JSON.stringify(value);
  });

const resolveArtifactContent = (context: Record<string, unknown>): string => {
  if (typeof context.content === "string") return context.content;
  if (typeof context.artifactContent === "string") return context.artifactContent;
  return JSON.stringify(context, null, 2);
};

const runArgv = (
  argv: ReadonlyArray<string>,
  cwd: string | undefined,
  timeoutMs: number,
): Effect.Effect<{ readonly stdout: string; readonly stderr: string }, J3OperationError> =>
  Effect.callback<{ readonly stdout: string; readonly stderr: string }, J3OperationError>(
    (resume) => {
      const [file, ...args] = argv;
      if (!file) {
        resume(Effect.fail(new J3OperationError({ message: "Command argv is empty" })));
        return;
      }
      NodeChildProcess.execFile(
        file,
        [...args],
        { cwd, timeout: timeoutMs, encoding: "utf8", maxBuffer: 10 * 1024 * 1024 },
        (error, stdout, stderr) => {
          if (error) {
            const detail = String(stderr).trim();
            resume(
              Effect.fail(
                new J3OperationError({
                  message: detail.length > 0 ? `${error.message}: ${detail}` : error.message,
                }),
              ),
            );
            return;
          }
          resume(Effect.succeed({ stdout: String(stdout), stderr: String(stderr) }));
        },
      );
    },
  );

const fetchWorker = (url: string, init?: RequestInit): Effect.Effect<number, J3OperationError> =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch(url, init);
      if (!response.ok) {
        throw new Error(`Worker responded ${response.status}`);
      }
      return response.status;
    },
    catch: toOpError(`GPU worker request failed (${url})`),
  });

type LeafLockWaiter = {
  readonly mode: "shared" | "exclusive";
  readonly grant: () => void;
};

interface ResourceLockState {
  readers: number;
  writer: boolean;
  waiters: LeafLockWaiter[];
}

export const layer = Layer.effect(
  GraphService,
  Effect.gen(function* () {
    const { sql } = yield* J3Database;
    const inbox = yield* InboxActivityService;

    const locks = new Map<string, ResourceLockState>();
    const leaseReleases = new Map<string, Array<() => void>>();

    const drainLock = (resource: string, state: ResourceLockState) => {
      while (state.waiters.length > 0) {
        const next = state.waiters[0]!;
        if (next.mode === "shared") {
          if (state.writer) break;
          state.waiters.shift();
          state.readers += 1;
          next.grant();
          continue;
        }
        if (state.writer || state.readers > 0) break;
        state.waiters.shift();
        state.writer = true;
        next.grant();
        break;
      }
      if (!state.writer && state.readers === 0 && state.waiters.length === 0) {
        locks.delete(resource);
      }
    };

    const acquireLock = (
      resource: string,
      mode: "shared" | "exclusive",
    ): Effect.Effect<() => void> =>
      Effect.callback<() => void>((resume) => {
        let state = locks.get(resource);
        if (!state) {
          state = { readers: 0, writer: false, waiters: [] };
          locks.set(resource, state);
        }
        const current = state;
        let released = false;
        const makeRelease = (): (() => void) => () => {
          if (released) return;
          released = true;
          const live = locks.get(resource);
          if (!live) return;
          if (mode === "shared") {
            live.readers = Math.max(0, live.readers - 1);
          } else {
            live.writer = false;
          }
          drainLock(resource, live);
        };
        const canGrantNow =
          mode === "shared"
            ? !current.writer && !current.waiters.some((waiter) => waiter.mode === "exclusive")
            : !current.writer && current.readers === 0 && current.waiters.length === 0;
        if (canGrantNow) {
          if (mode === "shared") current.readers += 1;
          else current.writer = true;
          resume(Effect.succeed(makeRelease()));
          return;
        }
        current.waiters.push({
          mode,
          grant: () => resume(Effect.succeed(makeRelease())),
        });
      });

    const trackLeaseRelease = (runId: string, release: () => void) => {
      const existing = leaseReleases.get(runId);
      if (existing) existing.push(release);
      else leaseReleases.set(runId, [release]);
    };

    const releaseRunLeases = (runId: string): Effect.Effect<void> =>
      Effect.sync(() => {
        const releases = leaseReleases.get(runId);
        if (!releases) return;
        leaseReleases.delete(runId);
        for (const release of releases.reverse()) release();
      });

    const listGraphs: GraphServiceShape["listGraphs"] = (filter) => {
      const agentId = filter?.agentId;
      const projectId = filter?.projectId;
      if (agentId !== undefined && projectId !== undefined) {
        return sql<GraphRow>`
          SELECT * FROM j3_graphs
          WHERE agent_id = ${agentId} AND project_id = ${projectId}
          ORDER BY updated_at DESC
        `.pipe(
          Effect.map((rows) => rows.map(mapGraphRow)),
          Effect.mapError(toOpError("Failed to list graphs")),
        );
      }
      if (agentId !== undefined) {
        return sql<GraphRow>`
          SELECT * FROM j3_graphs
          WHERE agent_id = ${agentId}
          ORDER BY updated_at DESC
        `.pipe(
          Effect.map((rows) => rows.map(mapGraphRow)),
          Effect.mapError(toOpError("Failed to list graphs")),
        );
      }
      if (projectId !== undefined) {
        return sql<GraphRow>`
          SELECT * FROM j3_graphs
          WHERE project_id = ${projectId}
          ORDER BY updated_at DESC
        `.pipe(
          Effect.map((rows) => rows.map(mapGraphRow)),
          Effect.mapError(toOpError("Failed to list graphs")),
        );
      }
      return sql<GraphRow>`
        SELECT * FROM j3_graphs ORDER BY updated_at DESC
      `.pipe(
        Effect.map((rows) => rows.map(mapGraphRow)),
        Effect.mapError(toOpError("Failed to list graphs")),
      );
    };

    const getGraph: GraphServiceShape["getGraph"] = (id) =>
      sql<GraphRow>`SELECT * FROM j3_graphs WHERE id = ${id} LIMIT 1`.pipe(
        Effect.map((rows) => (rows[0] ? mapGraphRow(rows[0]) : null)),
        Effect.mapError(toOpError("Failed to get graph")),
      );

    const createGraph: GraphServiceShape["createGraph"] = Effect.fn("GraphService.createGraph")(
      function* (input) {
        const topologyError = validateTopology(input.nodes, input.edges);
        if (topologyError) return yield* topologyError;
        const id = `graph_${NodeCrypto.randomUUID().slice(0, 12)}`;
        const now = new Date().toISOString();
        const nodes = [...input.nodes];
        const edges = [...input.edges];
        const kind = input.kind ?? inferGraphKind(nodes, edges);
        const agentId = input.agentId ?? null;
        const projectId = input.projectId ?? null;
        const description = input.description ?? "";
        const enabled = input.enabled ?? true;
        yield* sql`
          INSERT INTO j3_graphs (
            id, agent_id, project_id, name, description, enabled, kind,
            nodes_json, edges_json, created_at, updated_at
          ) VALUES (
            ${id}, ${agentId}, ${projectId}, ${input.name}, ${description}, ${enabled ? 1 : 0}, ${kind},
            ${JSON.stringify(nodes)}, ${JSON.stringify(edges)}, ${now}, ${now}
          )
        `.pipe(Effect.mapError(toOpError(`Failed to create graph "${input.name}"`)));
        return {
          id,
          agentId,
          projectId,
          name: input.name,
          description,
          enabled,
          kind,
          nodes,
          edges,
          createdAt: now,
          updatedAt: now,
        };
      },
    );

    const updateGraph: GraphServiceShape["updateGraph"] = Effect.fn("GraphService.updateGraph")(
      function* (id, patch) {
        const existing = yield* getGraph(id);
        if (!existing) {
          return yield* new J3OperationError({ message: `Graph not found: ${id}` });
        }
        const nodes = patch.nodes !== undefined ? [...patch.nodes] : existing.nodes;
        const edges = patch.edges !== undefined ? [...patch.edges] : existing.edges;
        if (patch.nodes !== undefined || patch.edges !== undefined) {
          const topologyError = validateTopology(nodes, edges);
          if (topologyError) return yield* topologyError;
        }
        const now = new Date().toISOString();
        const next: J3Graph = {
          ...existing,
          agentId: patch.agentId !== undefined ? patch.agentId : existing.agentId,
          projectId: patch.projectId !== undefined ? patch.projectId : existing.projectId,
          name: patch.name ?? existing.name,
          description: patch.description ?? existing.description,
          enabled: patch.enabled ?? existing.enabled,
          kind: patch.kind ?? existing.kind,
          nodes,
          edges,
          updatedAt: now,
        };
        yield* sql`
          UPDATE j3_graphs
          SET agent_id = ${next.agentId},
              project_id = ${next.projectId},
              name = ${next.name},
              description = ${next.description},
              enabled = ${next.enabled ? 1 : 0},
              kind = ${next.kind},
              nodes_json = ${JSON.stringify(next.nodes)},
              edges_json = ${JSON.stringify(next.edges)},
              updated_at = ${now}
          WHERE id = ${id}
        `.pipe(Effect.mapError(toOpError(`Failed to update graph "${id}"`)));
        return next;
      },
    );

    const deleteGraph: GraphServiceShape["deleteGraph"] = Effect.fn("GraphService.deleteGraph")(
      function* (id) {
        yield* sql`DELETE FROM j3_graph_runs WHERE graph_id = ${id}`.pipe(
          Effect.mapError(toOpError("Failed to delete graph runs")),
        );
        yield* sql`DELETE FROM j3_graphs WHERE id = ${id}`.pipe(
          Effect.mapError(toOpError("Failed to delete graph")),
        );
      },
    );

    const listRuns: GraphServiceShape["listRuns"] = Effect.fn("GraphService.listRuns")(function* (
      graphId,
      limit = 50,
    ) {
      const clamped = Math.max(1, Math.min(200, Math.floor(limit)));
      const rows = yield* sql<RunRow>`
        SELECT * FROM j3_graph_runs
        WHERE graph_id = ${graphId}
        ORDER BY started_at DESC
        LIMIT ${clamped}
      `.pipe(Effect.mapError(toOpError("Failed to list graph runs")));
      return rows.map(mapRunRow);
    });

    const getRun: GraphServiceShape["getRun"] = (runId) =>
      sql<RunRow>`SELECT * FROM j3_graph_runs WHERE id = ${runId} LIMIT 1`.pipe(
        Effect.map((rows) => (rows[0] ? mapRunRow(rows[0]) : null)),
        Effect.mapError(toOpError("Failed to get graph run")),
      );

    const insertRun = (run: J3GraphRun) =>
      sql`
        INSERT INTO j3_graph_runs (
          id, graph_id, trigger_kind, status, node_states_json, context_json,
          started_at, finished_at, error
        ) VALUES (
          ${run.id}, ${run.graphId}, ${run.triggerKind}, ${run.status},
          ${JSON.stringify(run.nodeStates)}, ${JSON.stringify(run.context)},
          ${run.startedAt}, ${run.finishedAt}, ${run.error}
        )
      `.pipe(Effect.mapError(toOpError("Failed to create graph run")));

    const saveRun = (run: J3GraphRun) =>
      sql`
        UPDATE j3_graph_runs
        SET status = ${run.status},
            node_states_json = ${JSON.stringify(run.nodeStates)},
            context_json = ${JSON.stringify(run.context)},
            finished_at = ${run.finishedAt},
            error = ${run.error}
        WHERE id = ${run.id}
      `.pipe(Effect.mapError(toOpError("Failed to save graph run")));

    const executeNode = (
      graph: J3Graph,
      runId: string,
      node: J3GraphNode,
      context: Record<string, unknown>,
    ): Effect.Effect<unknown, J3OperationError> => {
      const config = node.config;
      switch (node.kind) {
        case "trigger": {
          const triggerKind =
            typeof config.triggerKind === "string" ? config.triggerKind : "manual";
          return Effect.succeed({ triggerKind, input: { ...context } });
        }
        case "shell": {
          const rawArgv = config.argv;
          if (
            !Array.isArray(rawArgv) ||
            rawArgv.length === 0 ||
            !rawArgv.every((part): part is string => typeof part === "string")
          ) {
            return Effect.fail(
              new J3OperationError({ message: `Shell node ${node.id} requires non-empty argv` }),
            );
          }
          const cwd =
            typeof config.cwd === "string" && config.cwd.length > 0 ? config.cwd : undefined;
          const timeoutSec = typeof config.timeoutSec === "number" ? config.timeoutSec : undefined;
          const timeoutMs = timeoutSec !== undefined && timeoutSec > 0 ? timeoutSec * 1000 : 60_000;
          const stdoutFormat = config.stdoutFormat === "json" ? "json" : "text";
          return runArgv(rawArgv, cwd, timeoutMs).pipe(
            Effect.flatMap(({ stdout, stderr }) => {
              if (stdoutFormat === "json") {
                const trimmed = stdout.trim();
                if (trimmed.length === 0) {
                  return Effect.fail(
                    new J3OperationError({
                      message: `Shell node ${node.id} produced empty JSON stdout`,
                    }),
                  );
                }
                return Effect.try({
                  try: () => JSON.parse(trimmed) as unknown,
                  catch: toOpError(`Shell node ${node.id} produced invalid JSON stdout`),
                });
              }
              return Effect.succeed({ stdout, stderr });
            }),
          );
        }
        case "tool": {
          const tool = typeof config.tool === "string" ? config.tool : node.label;
          const rawCommand = config.command;
          if (rawCommand !== undefined) {
            if (
              !Array.isArray(rawCommand) ||
              rawCommand.length === 0 ||
              !rawCommand.every((part): part is string => typeof part === "string")
            ) {
              return Effect.fail(
                new J3OperationError({ message: `Tool node ${node.id} has invalid command argv` }),
              );
            }
            const cwd =
              typeof config.cwd === "string" && config.cwd.length > 0 ? config.cwd : undefined;
            return runArgv(rawCommand, cwd, 60_000).pipe(
              Effect.map(({ stdout, stderr }) => {
                const trimmed = stdout.trim();
                if (trimmed.length > 0) {
                  try {
                    return JSON.parse(trimmed) as unknown;
                  } catch {
                    return { stdout, stderr };
                  }
                }
                return { stdout, stderr };
              }),
            );
          }
          return Effect.succeed({
            tool,
            args: isPlainRecord(config.args) ? config.args : {},
            status: "recorded",
          });
        }
        case "gpu_lease": {
          const resource = typeof config.resource === "string" ? config.resource.trim() : "";
          if (resource.length === 0) {
            return Effect.fail(
              new J3OperationError({ message: `GPU lease node ${node.id} requires a resource` }),
            );
          }
          const mode = config.mode === "exclusive" ? "exclusive" : "shared";
          const action =
            config.action === "ensure_warm" ||
            config.action === "shutdown" ||
            config.action === "release"
              ? config.action
              : undefined;
          const workerUrl =
            typeof config.workerUrl === "string" ? config.workerUrl.trim().replace(/\/+$/, "") : "";
          return Effect.gen(function* () {
            const release = yield* acquireLock(resource, mode);
            trackLeaseRelease(runId, release);
            let workerStatus: number | null = null;
            if (workerUrl.length > 0 && action === "ensure_warm") {
              workerStatus = yield* fetchWorker(`${workerUrl}/health`, { method: "GET" });
            } else if (workerUrl.length > 0 && action === "shutdown") {
              workerStatus = yield* fetchWorker(`${workerUrl}/shutdown`, { method: "POST" });
            }
            return { resource, mode, action: action ?? null, workerStatus };
          });
        }
        case "gate": {
          return Effect.try({
            try: () => evaluateGateNode(node, context),
            catch: (cause) =>
              isJ3OperationError(cause) ? cause : toOpError(`Gate node ${node.id} failed`)(cause),
          });
        }
        case "agent": {
          const agentId = typeof config.agentId === "string" ? config.agentId.trim() : "";
          if (agentId.length === 0) {
            return Effect.fail(
              new J3OperationError({ message: `Agent node ${node.id} requires an agentId` }),
            );
          }
          const promptTemplate =
            typeof config.promptTemplate === "string" ? config.promptTemplate : "";
          const rendered = renderTemplate(promptTemplate, context);
          const channelId =
            typeof config.channelId === "string" && config.channelId.trim().length > 0
              ? config.channelId.trim()
              : undefined;
          return Effect.gen(function* () {
            if (channelId !== undefined) {
              const channels = Option.getOrUndefined(
                yield* Effect.serviceOption(ChannelOrchestratorService),
              );
              if (!channels) {
                return yield* new J3OperationError({
                  message: "Channel service is unavailable for agent node dispatch",
                });
              }
              const result = yield* channels.postMessage({
                channelId,
                body: rendered,
                senderKind: "agent",
                senderId: graph.agentId ?? "system",
                deliveryMode: "ping",
                targetAgentIds: [agentId],
              });
              return {
                dispatch: "channel",
                channelId,
                agentId,
                messageId: result.message.id,
                wakeAgentIds: [...result.wakeAgentIds],
              };
            }
            const threads = Option.getOrUndefined(
              yield* Effect.serviceOption(ThreadManagementService.ThreadManagementService),
            );
            if (!threads) {
              return yield* new J3OperationError({
                message: "Thread service is unavailable for agent node dispatch",
              });
            }
            const threadId = ThreadId.make(agentId);
            const shell = yield* threads
              .getThreadShell(threadId)
              .pipe(Effect.orElseSucceed(() => null));
            const projectId =
              shell?.projectId ?? (graph.projectId ? ProjectId.make(graph.projectId) : null);
            if (!projectId) {
              return yield* new J3OperationError({
                message: `Could not resolve project for agent thread ${agentId}`,
              });
            }
            const outputSchema = isPlainRecord(config.outputSchema)
              ? (config.outputSchema as ThreadManagementService.ThreadManagementSendInput["outputSchema"])
              : undefined;
            const sent = yield* threads
              .sendToThread({
                projectId,
                threadId,
                commandId: CommandId.make(`j3-graph:${runId}:${node.id}`),
                messageId: MessageId.make(NodeCrypto.randomUUID()),
                text: rendered,
                attachments: [],
                mode: "queue",
                createdBy: "user",
                creationSource: "server",
                ...(outputSchema ? { outputSchema } : {}),
              })
              .pipe(Effect.mapError(toOpError(`Agent node ${node.id} could not reach ${agentId}`)));
            return {
              dispatch: "thread",
              threadId: String(threadId),
              runId: String(sent.run.id),
              messageId: String(sent.message.id),
              delivery: sent.delivery,
            };
          });
        }
        case "human_approval":
          return Effect.succeed(null);
        case "artifact_publish": {
          const slug = typeof config.slug === "string" ? config.slug.trim() : "";
          const title =
            typeof config.title === "string" && config.title.trim().length > 0
              ? config.title.trim()
              : slug;
          if (slug.length === 0 || title.length === 0) {
            return Effect.fail(
              new J3OperationError({
                message: `Artifact publish node ${node.id} requires slug and title`,
              }),
            );
          }
          const channelId =
            typeof config.channelId === "string" && config.channelId.trim().length > 0
              ? config.channelId.trim()
              : (graph.projectId ??
                (graph.agentId ? `thread_${graph.agentId}` : `graph_${graph.id}`));
          const content = resolveArtifactContent(context);
          const author = graph.agentId ?? "graph";
          return Effect.gen(function* () {
            const artifacts = Option.getOrUndefined(yield* Effect.serviceOption(ArtifactService));
            if (!artifacts) {
              return yield* new J3OperationError({
                message: "Artifact service is unavailable for artifact_publish node",
              });
            }
            const existing = yield* artifacts.getArtifact(slug);
            if (existing) {
              const updated = yield* artifacts.patchArtifact({
                idOrSlug: existing.id,
                expectedVersion: existing.version,
                title,
                content,
                author,
              });
              return {
                artifactId: updated.id,
                slug: updated.slug,
                title: updated.title,
                version: updated.version,
                updated: true,
              };
            }
            const created = yield* artifacts.createArtifact({
              channelId,
              slug,
              title,
              content,
              author,
              kind: "markdown",
            });
            return {
              artifactId: created.id,
              slug: created.slug,
              title: created.title,
              version: created.version,
              updated: false,
            };
          });
        }
      }
    };

    const isEdgeActive = (
      edge: J3GraphEdge,
      sourceNode: J3GraphNode,
      sourceState: J3GraphNodeRunState,
    ): boolean => {
      if (sourceState.status !== "succeeded") return false;
      if (sourceNode.kind === "gate") {
        const output = sourceState.output;
        if (isPlainRecord(output)) {
          const selectedBranches = Array.isArray(output.selectedBranches)
            ? output.selectedBranches.filter(
                (branch): branch is string => typeof branch === "string",
              )
            : [];
          if (edge.branch === undefined) return output.matched === true;
          return selectedBranches.includes(edge.branch);
        }
        return edge.branch === undefined || edge.branch === "true";
      }
      if (edge.branch === undefined || edge.branch === "true" || edge.branch === "default") {
        return true;
      }
      const output = sourceState.output;
      if (isPlainRecord(output) && Array.isArray(output.selectedBranches)) {
        return output.selectedBranches.includes(edge.branch);
      }
      return false;
    };

    const executeGraphRun = Effect.fn("GraphService.executeGraphRun")(function* (
      graph: J3Graph,
      run: J3GraphRun,
      order: ReadonlyArray<J3GraphNode>,
    ) {
      const nodeStates: Record<string, J3GraphNodeRunState> = { ...run.nodeStates };
      const context: Record<string, unknown> = { ...run.context };
      let status: J3GraphRunStatus = "running";
      let finishedAt: string | null = null;
      let error: string | null = null;
      const snapshot = (): J3GraphRun => ({
        ...run,
        status,
        nodeStates: { ...nodeStates },
        context: { ...context },
        finishedAt,
        error,
      });
      const persist = () => saveRun(snapshot());
      const nodeById = new Map(graph.nodes.map((node) => [node.id, node] as const));
      const incoming = new Map<string, J3GraphEdge[]>();
      for (const edge of graph.edges) {
        const existing = incoming.get(edge.to);
        if (existing) existing.push(edge);
        else incoming.set(edge.to, [edge]);
      }

      for (const node of order) {
        const existingState = nodeStates[node.id] ?? {
          nodeId: node.id,
          status: "pending" as const,
        };
        if (
          existingState.status === "succeeded" ||
          existingState.status === "skipped" ||
          existingState.status === "failed"
        ) {
          continue;
        }
        if (existingState.status === "waiting_approval") {
          status = "waiting_approval";
          return snapshot();
        }
        const incomingEdges = incoming.get(node.id) ?? [];
        const active =
          incomingEdges.length === 0 ||
          incomingEdges.some((edge) => {
            const sourceNode = nodeById.get(edge.from);
            const sourceState = nodeStates[edge.from];
            if (!sourceNode || !sourceState) return false;
            return isEdgeActive(edge, sourceNode, sourceState);
          });
        if (!active) {
          nodeStates[node.id] = {
            nodeId: node.id,
            status: "skipped",
            finishedAt: new Date().toISOString(),
          };
          yield* persist();
          continue;
        }
        const startedAt = new Date().toISOString();
        nodeStates[node.id] = { nodeId: node.id, status: "running", startedAt };
        yield* persist();

        if (node.kind === "human_approval") {
          const title =
            typeof node.config.title === "string" && node.config.title.trim().length > 0
              ? node.config.title.trim()
              : node.label;
          const description =
            typeof node.config.description === "string" && node.config.description.trim().length > 0
              ? node.config.description.trim()
              : undefined;
          const channelId =
            typeof node.config.channelId === "string" && node.config.channelId.trim().length > 0
              ? node.config.channelId.trim()
              : (graph.projectId ??
                (graph.agentId ? `thread_${graph.agentId}` : `graph_${graph.id}`));
          yield* inbox.pingUserInbox({
            channelId,
            agentId: graph.agentId ?? "system",
            summary:
              description !== undefined
                ? `Approval requested: ${title} (${description})`
                : `Approval requested: ${title}`,
          });
          nodeStates[node.id] = { nodeId: node.id, status: "waiting_approval", startedAt };
          status = "waiting_approval";
          finishedAt = null;
          yield* persist();
          return snapshot();
        }

        const result = yield* executeNode(graph, run.id, node, context).pipe(
          Effect.map((output) => ({ ok: true as const, output })),
          Effect.catch((cause) => Effect.succeed({ ok: false as const, error: cause.message })),
        );
        const endedAt = new Date().toISOString();
        if (!result.ok) {
          nodeStates[node.id] = {
            nodeId: node.id,
            status: "failed",
            startedAt,
            finishedAt: endedAt,
            error: result.error,
          };
          status = "failed";
          error = result.error;
          finishedAt = endedAt;
          for (const other of graph.nodes) {
            const state = nodeStates[other.id];
            if (state?.status === "pending") {
              nodeStates[other.id] = {
                nodeId: other.id,
                status: "skipped",
                finishedAt: endedAt,
              };
            }
          }
          yield* persist();
          yield* releaseRunLeases(run.id);
          return snapshot();
        }
        nodeStates[node.id] = {
          nodeId: node.id,
          status: "succeeded",
          startedAt,
          finishedAt: endedAt,
          output: result.output,
        };
        applyOutputToContext(context, node.id, result.output);
        yield* persist();
      }

      status = "succeeded";
      finishedAt = new Date().toISOString();
      error = null;
      yield* persist();
      yield* releaseRunLeases(run.id);
      return snapshot();
    });

    const runGraph: GraphServiceShape["runGraph"] = Effect.fn("GraphService.runGraph")(
      function* (graphId, options) {
        const graph = yield* getGraph(graphId);
        if (!graph) {
          return yield* new J3OperationError({ message: `Graph not found: ${graphId}` });
        }
        const order = topologicalOrder(graph.nodes, graph.edges);
        if (!order) {
          return yield* new J3OperationError({
            message: `Graph "${graph.name}" contains a cycle`,
          });
        }
        const triggerNode = graph.nodes.find((node) => node.kind === "trigger");
        const triggerKind =
          options?.triggerKind ??
          (triggerNode && typeof triggerNode.config.triggerKind === "string"
            ? triggerNode.config.triggerKind
            : "manual");
        const now = new Date().toISOString();
        const nodeStates: Record<string, J3GraphNodeRunState> = {};
        for (const node of graph.nodes) {
          nodeStates[node.id] = { nodeId: node.id, status: "pending" };
        }
        const run: J3GraphRun = {
          id: `grun_${NodeCrypto.randomUUID().slice(0, 12)}`,
          graphId,
          triggerKind,
          status: "running",
          nodeStates,
          context: { ...options?.input },
          startedAt: now,
          finishedAt: null,
          error: null,
        };
        yield* insertRun(run);
        return yield* executeGraphRun(graph, run, order);
      },
    );

    const resolveApproval: GraphServiceShape["resolveApproval"] = Effect.fn(
      "GraphService.resolveApproval",
    )(function* (runId, nodeId, decision, note) {
      const run = yield* getRun(runId);
      if (!run) {
        return yield* new J3OperationError({ message: `Graph run not found: ${runId}` });
      }
      if (run.status !== "waiting_approval") {
        return yield* new J3OperationError({
          message: `Graph run ${runId} is not waiting for approval`,
        });
      }
      const state = run.nodeStates[nodeId];
      if (!state || state.status !== "waiting_approval") {
        return yield* new J3OperationError({
          message: `Node ${nodeId} is not waiting for approval`,
        });
      }
      const graph = yield* getGraph(run.graphId);
      if (!graph) {
        return yield* new J3OperationError({ message: `Graph not found: ${run.graphId}` });
      }
      const now = new Date().toISOString();
      if (decision === "reject") {
        const reason =
          note !== undefined && note.trim().length > 0 ? note.trim() : "Rejected by human";
        const nodeStates: Record<string, J3GraphNodeRunState> = {
          ...run.nodeStates,
          [nodeId]: { ...state, status: "failed", finishedAt: now, error: reason },
        };
        for (const [id, nodeState] of Object.entries(nodeStates)) {
          if (nodeState.status === "pending") {
            nodeStates[id] = { nodeId: id, status: "skipped", finishedAt: now };
          }
        }
        const context = { ...run.context };
        applyOutputToContext(context, nodeId, { approved: false, note: note ?? null });
        const rejected: J3GraphRun = {
          ...run,
          status: "failed",
          nodeStates,
          context,
          finishedAt: now,
          error: reason,
        };
        yield* saveRun(rejected);
        yield* releaseRunLeases(run.id);
        return rejected;
      }
      const approvalOutput = { approved: true, decision, note: note ?? null };
      const nodeStates: Record<string, J3GraphNodeRunState> = {
        ...run.nodeStates,
        [nodeId]: { ...state, status: "succeeded", finishedAt: now, output: approvalOutput },
      };
      const context = { ...run.context };
      applyOutputToContext(context, nodeId, approvalOutput);
      const resumed: J3GraphRun = {
        ...run,
        status: "running",
        nodeStates,
        context,
        finishedAt: null,
        error: null,
      };
      yield* saveRun(resumed);
      const order = topologicalOrder(graph.nodes, graph.edges);
      if (!order) {
        return yield* new J3OperationError({
          message: `Graph "${graph.name}" contains a cycle`,
        });
      }
      return yield* executeGraphRun(graph, resumed, order);
    });

    return {
      listGraphs,
      getGraph,
      createGraph,
      updateGraph,
      deleteGraph,
      listRuns,
      getRun,
      runGraph,
      resolveApproval,
    };
  }),
);
