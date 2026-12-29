// oxlint-disable effecttsgo/deterministic-keys effecttsgo/node-builtin-import effecttsgo/global-date-in-effect effecttsgo/global-json-in-effect effecttsgo/global-fetch-in-effect effecttsgo/effect-fn-opportunity unicorn/require-post-message-target-origin -- J3 graph executor persists/runs argv nodes and posts via channels.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeProcess from "node:process";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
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
import { OptMemService } from "./OptMemService.ts";
import { QueueService } from "./QueueService.ts";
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
  readonly tickScheduledGraphs: (
    now?: Date,
  ) => Effect.Effect<ReadonlyArray<string>, J3OperationError>;
  readonly startScheduler: (intervalMs?: number) => Effect.Effect<void, never, Scope.Scope>;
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

const CRON_WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const parseCronField = (rawField: string, min: number, max: number): ReadonlySet<number> | null => {
  const field = rawField === "?" ? "*" : rawField;
  const values = new Set<number>();
  const add = (value: number) => {
    values.add(value === 7 && max === 7 ? 0 : value);
  };
  if (field === "*") {
    for (let value = min; value <= max; value += 1) add(value);
    return values;
  }
  for (const segment of field.split(",")) {
    if (segment.length === 0) return null;
    const parts = segment.split("/");
    if (parts.length > 2) return null;
    const rangePart = parts[0] ?? "";
    const stepRaw = parts[1];
    let step = 1;
    if (stepRaw !== undefined) {
      if (!/^\d+$/.test(stepRaw)) return null;
      step = Number(stepRaw);
      if (step <= 0) return null;
    }
    let start: number;
    let end: number;
    if (rangePart === "*") {
      start = min;
      end = max;
    } else if (rangePart.includes("-")) {
      const bounds = rangePart.split("-");
      if (bounds.length !== 2) return null;
      const left = bounds[0] ?? "";
      const right = bounds[1] ?? "";
      if (!/^\d+$/.test(left) || !/^\d+$/.test(right)) return null;
      start = Number(left);
      end = Number(right);
    } else {
      if (!/^\d+$/.test(rangePart)) return null;
      start = Number(rangePart);
      end = stepRaw !== undefined ? max : start;
    }
    if (start < min || start > max || end < min || end > max || end < start) return null;
    for (let value = start; value <= end; value += step) add(value);
  }
  return values;
};

const zonedCronParts = (date: Date, timezone: string) => {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    weekday: "short",
  });
  const parts: Record<string, string> = {};
  for (const part of formatter.formatToParts(date)) {
    parts[part.type] = part.value;
  }
  return {
    minute: Number(parts.minute),
    hour: Number(parts.hour),
    day: Number(parts.day),
    month: Number(parts.month),
    weekday: CRON_WEEKDAY_INDEX[parts.weekday ?? ""] ?? -1,
  };
};

export const matchesCronExpression = (cron: string, date: Date, timezone?: string): boolean => {
  const trimmedCron = cron.trim();
  if (trimmedCron.length === 0) return false;
  const fields = trimmedCron.split(/\s+/);
  if (fields.length !== 5) return false;
  const [minuteField = "", hourField = "", dayField = "", monthField = "", dowField = ""] = fields;
  const minutes = parseCronField(minuteField, 0, 59);
  const hours = parseCronField(hourField, 0, 23);
  const days = parseCronField(dayField, 1, 31);
  const months = parseCronField(monthField, 1, 12);
  const weekdays = parseCronField(dowField, 0, 7);
  if (!minutes || !hours || !days || !months || !weekdays) return false;
  const tz = timezone !== undefined && timezone.trim().length > 0 ? timezone.trim() : "UTC";
  let parts: ReturnType<typeof zonedCronParts>;
  try {
    parts = zonedCronParts(date, tz);
  } catch {
    return false;
  }
  if (!minutes.has(parts.minute) || !hours.has(parts.hour) || !months.has(parts.month)) {
    return false;
  }
  const domRestricted = dayField !== "*" && dayField !== "?";
  const dowRestricted = dowField !== "*" && dowField !== "?";
  const domMatch = days.has(parts.day);
  const dowMatch = weekdays.has(parts.weekday);
  if (domRestricted && dowRestricted) return domMatch || dowMatch;
  if (domRestricted) return domMatch;
  if (dowRestricted) return dowMatch;
  return true;
};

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

const isTruthyValue = (value: unknown): boolean => {
  if (value === null || value === undefined || value === false) return false;
  if (typeof value === "number") return value !== 0 && !Number.isNaN(value);
  if (typeof value === "string") {
    const lowered = value.trim().toLowerCase();
    return (
      lowered.length > 0 &&
      lowered !== "false" &&
      lowered !== "0" &&
      lowered !== "null" &&
      lowered !== "undefined"
    );
  }
  if (Array.isArray(value)) return value.length > 0;
  return true;
};

const containsValue = (left: unknown, right: unknown): boolean => {
  if (typeof left === "string") return left.includes(String(right));
  if (Array.isArray(left)) return left.some((candidate) => valuesEqual(candidate, right));
  if (isPlainRecord(left)) return Object.prototype.hasOwnProperty.call(left, String(right));
  return false;
};

const PREDICATE_PATTERN =
  /^\s*([A-Za-z_$][A-Za-z0-9_$.]*)\s*(===|!==|==|!=|>=|<=|>|<|\bcontains\b|\bin\b)\s*(.+?)\s*$/;
const UNARY_FUNCTION_PATTERN = /^\s*(truthy|falsy)\s*\(\s*([A-Za-z_$][A-Za-z0-9_$.]*)\s*\)\s*$/;
const UNARY_INFIX_PATTERN = /^\s*([A-Za-z_$][A-Za-z0-9_$.]*)\s+(truthy|falsy)\s*$/;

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
  const unaryFunctionMatch = UNARY_FUNCTION_PATTERN.exec(trimmed);
  if (unaryFunctionMatch) {
    const [, kind = "truthy", path = ""] = unaryFunctionMatch;
    const truthy = isTruthyValue(resolveGateVariable(path, context));
    return kind === "truthy" ? truthy : !truthy;
  }
  const unaryInfixMatch = UNARY_INFIX_PATTERN.exec(trimmed);
  if (unaryInfixMatch) {
    const [, path = "", kind = "truthy"] = unaryInfixMatch;
    const truthy = isTruthyValue(resolveGateVariable(path, context));
    return kind === "truthy" ? truthy : !truthy;
  }
  const match = PREDICATE_PATTERN.exec(trimmed);
  if (!match) {
    throw new J3OperationError({ message: `Invalid predicate expression: ${expression}` });
  }
  const [, leftRaw = "", opRaw = "", rightRaw = ""] = match;
  const left = resolveGateVariable(leftRaw, context);
  const op = opRaw === "===" ? "==" : opRaw === "!==" ? "!=" : opRaw;
  if (op === "in") {
    return parseListLiteral(rightRaw).some((candidate) => valuesEqual(left, candidate));
  }
  const right = parseScalarLiteral(rightRaw);
  if (op === "contains") {
    return containsValue(left, right);
  }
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

const readPredicateExpression = (config: Record<string, unknown>): string => {
  if (typeof config.expr === "string") return config.expr;
  if (typeof config.predicate === "string") return config.predicate;
  if (typeof config.expression === "string") return config.expression;
  return "";
};

const evaluateGateNode = (
  node: J3GraphNode,
  context: Record<string, unknown>,
): { readonly matched: boolean; readonly selectedBranches: ReadonlyArray<string> } => {
  const expression = readPredicateExpression(node.config);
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

const evaluateConditionNode = (
  node: J3GraphNode,
  context: Record<string, unknown>,
): Record<string, unknown> => {
  const expression = readPredicateExpression(node.config);
  const branches = isPlainRecord(node.config.branches)
    ? node.config.branches
    : isPlainRecord(node.config.cases)
      ? node.config.cases
      : null;
  const matchedBranches: string[] = [];
  if (branches) {
    for (const [branchName, branchExpression] of Object.entries(branches)) {
      if (typeof branchExpression !== "string") continue;
      if (evaluatePredicate(branchExpression, context)) matchedBranches.push(branchName);
    }
  }
  const hasExpression = expression.trim().length > 0;
  const passed = hasExpression
    ? evaluatePredicate(expression, context)
    : matchedBranches.length > 0;
  const output: Record<string, unknown> = {
    passed,
    branch: passed ? "true" : "false",
  };
  if (branches) {
    output.selectedBranches = [...new Set([passed ? "true" : "false", ...matchedBranches])];
  }
  return output;
};

const tryParseStructuredJson = (stdout: string): unknown => {
  const trimmed = stdout.trim();
  if (
    trimmed.length === 0 ||
    !(
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    )
  ) {
    return undefined;
  }
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
};

const findBalancedJson = (text: string, start: number): string | null => {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === "{" || char === "[") depth += 1;
    else if (char === "}" || char === "]") {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
};

const extractJsonFromText = (text: string): unknown => {
  const trimmed = text.trim();
  if (trimmed.length === 0) return undefined;
  const fencePattern = /```([A-Za-z0-9_-]*)\s*\n?([\s\S]*?)```/g;
  let untagged: unknown;
  let tagged: unknown;
  for (const match of trimmed.matchAll(fencePattern)) {
    const language = (match[1] ?? "").trim().toLowerCase();
    if (language.length > 0 && language !== "json") continue;
    const body = (match[2] ?? "").trim();
    if (body.length === 0) continue;
    try {
      const parsed = JSON.parse(body) as unknown;
      if (language === "json") tagged = parsed;
      else if (untagged === undefined) untagged = parsed;
    } catch {
      continue;
    }
  }
  if (tagged !== undefined) return tagged;
  if (untagged !== undefined) return untagged;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    // not raw JSON, scan for an embedded object or array below
  }
  for (let index = 0; index < trimmed.length; index += 1) {
    const char = trimmed[index]!;
    if (char !== "{" && char !== "[") continue;
    const candidate = findBalancedJson(trimmed, index);
    if (candidate === null) continue;
    try {
      return JSON.parse(candidate) as unknown;
    } catch {
      continue;
    }
  }
  return undefined;
};

const shorthandToJsonSchema = (
  fields: Readonly<Record<string, unknown>>,
): Readonly<Record<string, Schema.Json>> | undefined => {
  const entries = Object.entries(fields).filter(
    (entry): entry is [string, string] =>
      typeof entry[1] === "string" && entry[1].trim().length > 0,
  );
  if (entries.length === 0) return undefined;
  const properties: Record<string, Schema.Json> = {};
  for (const [key, type] of entries) {
    properties[key] = { type: type.trim() };
  }
  return {
    type: "object",
    properties,
    required: entries.map(([key]) => key),
    additionalProperties: false,
  };
};

const toThreadOutputSchema = (
  node: J3GraphNode,
  config: Record<string, unknown>,
): Readonly<Record<string, Schema.Json>> | undefined => {
  const configSchema = config.outputSchema;
  if (isPlainRecord(configSchema)) {
    if (configSchema.type === "object" && isPlainRecord(configSchema.properties)) {
      return configSchema as Readonly<Record<string, Schema.Json>>;
    }
    const shorthand = shorthandToJsonSchema(configSchema);
    if (shorthand !== undefined) return shorthand;
  }
  if (node.outputSchema !== undefined) return shorthandToJsonSchema(node.outputSchema);
  return undefined;
};

const extractHtmlPage = (html: string): { readonly title: string; readonly text: string } => {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html);
  const title = (titleMatch?.[1] ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const withoutScripts = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, " ");
  const text = withoutScripts
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 4000);
  return { title, text };
};

const fetchBrowserPage = (
  url: string,
): Effect.Effect<
  {
    readonly status: number;
    readonly title: string;
    readonly text: string;
    readonly contentType: string;
  },
  J3OperationError
> =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      if (!response.ok) {
        throw new Error(
          `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}`,
        );
      }
      const html = await response.text();
      const { title, text } = extractHtmlPage(html);
      return {
        status: response.status,
        title,
        text,
        contentType: response.headers.get("content-type") ?? "",
      };
    },
    catch: toOpError(`Browser node request failed (${url})`),
  });

const stringConfigValue = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

const parseBrowserProfileIdFromPolicy = (raw: string): string | undefined => {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return isPlainRecord(parsed) ? stringConfigValue(parsed.browserProfileId) : undefined;
  } catch {
    return undefined;
  }
};

const interpolateTemplates = (value: unknown, context: Record<string, unknown>): unknown => {
  if (typeof value === "string") return renderTemplate(value, context);
  if (Array.isArray(value)) return value.map((item) => interpolateTemplates(item, context));
  if (isPlainRecord(value)) {
    const next: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
      next[key] = interpolateTemplates(nested, context);
    }
    return next;
  }
  return value;
};

const buildStructuredOutputFooter = (node: J3GraphNode): string => {
  if (node.outputType !== "json" && node.outputSchema === undefined) return "";
  const entries = node.outputSchema ? Object.entries(node.outputSchema) : [];
  if (entries.length === 0) {
    return "\n\nStructured output required: end your reply with a valid fenced ```json code block.";
  }
  const lines = entries
    .map(([key, type]) => `  ${JSON.stringify(key)}: ${JSON.stringify(type)}`)
    .join(",\n");
  return [
    "\n\nStructured output required: end your reply with a fenced ```json code block matching these keys:",
    "```json",
    "{",
    lines,
    "}",
    "```",
  ].join("\n");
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
  env?: Readonly<Record<string, string>>,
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
        {
          cwd,
          timeout: timeoutMs,
          encoding: "utf8",
          maxBuffer: 10 * 1024 * 1024,
          ...(env !== undefined ? { env: { ...NodeProcess.env, ...env } } : {}),
        },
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
          ORDER BY created_at ASC, id ASC
        `.pipe(
          Effect.map((rows) => rows.map(mapGraphRow)),
          Effect.mapError(toOpError("Failed to list graphs")),
        );
      }
      if (agentId !== undefined) {
        return sql<GraphRow>`
          SELECT * FROM j3_graphs
          WHERE agent_id = ${agentId}
          ORDER BY created_at ASC, id ASC
        `.pipe(
          Effect.map((rows) => rows.map(mapGraphRow)),
          Effect.mapError(toOpError("Failed to list graphs")),
        );
      }
      if (projectId !== undefined) {
        return sql<GraphRow>`
          SELECT * FROM j3_graphs
          WHERE project_id = ${projectId}
          ORDER BY created_at ASC, id ASC
        `.pipe(
          Effect.map((rows) => rows.map(mapGraphRow)),
          Effect.mapError(toOpError("Failed to list graphs")),
        );
      }
      return sql<GraphRow>`
        SELECT * FROM j3_graphs ORDER BY created_at ASC, id ASC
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
        if (topologicalOrder(input.nodes, input.edges) === null) {
          return yield* new J3OperationError({ message: "Graph contains a cycle" });
        }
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
          if (topologicalOrder(nodes, edges) === null) {
            return yield* new J3OperationError({ message: "Graph contains a cycle" });
          }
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

    const resolveBrowserProfileId = Effect.fn("GraphService.resolveBrowserProfileId")(function* (
      graph: J3Graph,
      config: Record<string, unknown>,
    ) {
      const direct =
        stringConfigValue(config.profileId) ?? stringConfigValue(config.browserProfileId);
      if (direct) return direct;
      if (graph.agentId) {
        const rows = yield* sql<{ readonly policy: string | null }>`
          SELECT delegation_policy_json AS policy FROM j3_channels
          WHERE t3_thread_id = ${graph.agentId} AND delegation_policy_json IS NOT NULL
          LIMIT 1
        `.pipe(Effect.mapError(toOpError("Failed to resolve browser profile")));
        const raw = rows[0]?.policy;
        if (raw) {
          const fromPolicy = parseBrowserProfileIdFromPolicy(raw);
          if (fromPolicy) return fromPolicy;
        }
      }
      return "default";
    });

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
          const rawCommand = config.command;
          let shellArgv: ReadonlyArray<string> | undefined;
          if (
            Array.isArray(rawArgv) &&
            rawArgv.length > 0 &&
            rawArgv.every((part): part is string => typeof part === "string")
          ) {
            shellArgv = rawArgv.map((part) => renderTemplate(part, context));
          } else if (typeof rawArgv === "string" && rawArgv.trim().length > 0) {
            shellArgv = ["sh", "-c", renderTemplate(rawArgv, context)];
          } else if (
            Array.isArray(rawCommand) &&
            rawCommand.length > 0 &&
            rawCommand.every((part): part is string => typeof part === "string")
          ) {
            shellArgv = rawCommand.map((part) => renderTemplate(part, context));
          } else if (typeof rawCommand === "string" && rawCommand.trim().length > 0) {
            shellArgv = ["sh", "-c", renderTemplate(rawCommand, context)];
          } else if (typeof config.cmd === "string" && config.cmd.trim().length > 0) {
            shellArgv = ["sh", "-c", renderTemplate(config.cmd, context)];
          }
          if (!shellArgv || shellArgv.length === 0) {
            return Effect.fail(
              new J3OperationError({ message: `Shell node ${node.id} requires non-empty argv` }),
            );
          }
          const cwd =
            typeof config.cwd === "string" && config.cwd.length > 0 ? config.cwd : undefined;
          const timeoutSec = typeof config.timeoutSec === "number" ? config.timeoutSec : undefined;
          const timeoutMs = timeoutSec !== undefined && timeoutSec > 0 ? timeoutSec * 1000 : 60_000;
          const stdoutFormat = config.stdoutFormat === "json" ? "json" : "text";
          return runArgv(shellArgv, cwd, timeoutMs).pipe(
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
              const parsedJson = tryParseStructuredJson(stdout);
              return Effect.succeed({
                stdout,
                stderr,
                exitCode: 0,
                ok: true,
                ...(parsedJson !== undefined ? { json: parsedJson } : {}),
              });
            }),
          );
        }
        case "tool": {
          const rawCommand = config.command ?? config.argv ?? config.cmd;
          let commandArgv: ReadonlyArray<string>;
          if (Array.isArray(rawCommand)) {
            if (
              rawCommand.length === 0 ||
              !rawCommand.every((part): part is string => typeof part === "string")
            ) {
              return Effect.fail(
                new J3OperationError({ message: "CLI tool node requires config.command" }),
              );
            }
            commandArgv = rawCommand.map((part) => renderTemplate(part, context));
          } else if (typeof rawCommand === "string" && rawCommand.trim().length > 0) {
            commandArgv = ["sh", "-c", renderTemplate(rawCommand, context)];
          } else {
            return Effect.fail(
              new J3OperationError({ message: "CLI tool node requires config.command" }),
            );
          }
          const cwd =
            typeof config.cwd === "string" && config.cwd.length > 0 ? config.cwd : undefined;
          return runArgv(commandArgv, cwd, 60_000).pipe(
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
        case "mcp_tool": {
          const rawToolName =
            typeof config.toolName === "string"
              ? config.toolName
              : typeof config.tool === "string"
                ? config.tool
                : "";
          const toolName = renderTemplate(rawToolName, context).trim();
          if (toolName.length === 0) {
            return Effect.fail(
              new J3OperationError({
                message: `Unsupported or unconfigured mcp_tool: node ${node.id} is missing toolName`,
              }),
            );
          }
          const rawArgs = isPlainRecord(config.args) ? config.args : {};
          const interpolated = interpolateTemplates(rawArgs, context);
          const args = isPlainRecord(interpolated) ? interpolated : {};
          return Effect.gen(function* () {
            switch (toolName) {
              case "artifact_create": {
                const title = stringConfigValue(args.title);
                if (!title) {
                  return yield* new J3OperationError({
                    message: "MCP tool artifact_create requires a non-empty title",
                  });
                }
                const artifacts = Option.getOrUndefined(
                  yield* Effect.serviceOption(ArtifactService),
                );
                if (!artifacts) {
                  return yield* new J3OperationError({
                    message: "Artifact service is unavailable for mcp_tool artifact_create",
                  });
                }
                const slug = stringConfigValue(args.slug);
                const kindRaw = stringConfigValue(args.kind);
                const kind =
                  kindRaw === "code" ||
                  kindRaw === "design" ||
                  kindRaw === "spec" ||
                  kindRaw === "adr" ||
                  kindRaw === "markdown"
                    ? kindRaw
                    : "markdown";
                const channelId =
                  stringConfigValue(args.channelId) ??
                  graph.projectId ??
                  (graph.agentId ? `thread_${graph.agentId}` : `graph_${graph.id}`);
                const created = yield* artifacts.createArtifact({
                  channelId,
                  title,
                  content: typeof args.content === "string" ? args.content : "",
                  author: stringConfigValue(args.author) ?? graph.agentId ?? "graph",
                  kind,
                  ...(slug ? { slug } : {}),
                });
                return {
                  toolName,
                  args,
                  status: "executed" as const,
                  result: {
                    artifactId: created.id,
                    slug: created.slug,
                    title: created.title,
                    version: created.version,
                  },
                };
              }
              case "queue_add": {
                const channelId =
                  stringConfigValue(args.channelId) ??
                  graph.projectId ??
                  (graph.agentId ? `thread_${graph.agentId}` : undefined);
                if (!channelId) {
                  return yield* new J3OperationError({
                    message: "MCP tool queue_add requires a non-empty channelId",
                  });
                }
                const title = stringConfigValue(args.title);
                if (!title) {
                  return yield* new J3OperationError({
                    message: "MCP tool queue_add requires a non-empty title",
                  });
                }
                const queue = Option.getOrUndefined(yield* Effect.serviceOption(QueueService));
                if (!queue) {
                  return yield* new J3OperationError({
                    message: "Queue service is unavailable for mcp_tool queue_add",
                  });
                }
                const details = stringConfigValue(args.details);
                const assigneeAgentId = stringConfigValue(args.assigneeAgentId);
                const refUri = stringConfigValue(args.refUri);
                const task = yield* queue.addTask({
                  channelId,
                  title,
                  ...(details ? { details } : {}),
                  ...(assigneeAgentId ? { assigneeAgentId } : {}),
                  ...(typeof args.priority === "number" ? { priority: args.priority } : {}),
                  ...(refUri ? { refUri } : {}),
                });
                return {
                  toolName,
                  args,
                  status: "executed" as const,
                  result: {
                    taskId: task.id,
                    channelId: task.channelId,
                    title: task.title,
                    status: task.status,
                  },
                };
              }
              case "memo_note": {
                const treeId =
                  stringConfigValue(args.treeId) ??
                  (graph.agentId ? `mem_thread_${graph.agentId}` : undefined);
                if (!treeId) {
                  return yield* new J3OperationError({
                    message: "MCP tool memo_note requires a non-empty treeId",
                  });
                }
                const content = stringConfigValue(args.content);
                if (!content) {
                  return yield* new J3OperationError({
                    message: "MCP tool memo_note requires a non-empty content",
                  });
                }
                const memory = Option.getOrUndefined(yield* Effect.serviceOption(OptMemService));
                if (!memory) {
                  return yield* new J3OperationError({
                    message: "Memory service is unavailable for mcp_tool memo_note",
                  });
                }
                const entry = yield* memory.memoNote({
                  treeId,
                  author: stringConfigValue(args.author) ?? graph.agentId ?? "graph",
                  content,
                });
                return {
                  toolName,
                  args,
                  status: "executed" as const,
                  result: { entryId: entry.id, treeId: entry.treeId, idx: entry.idx },
                };
              }
              case "channel_post": {
                const channelId = stringConfigValue(args.channelId);
                if (!channelId) {
                  return yield* new J3OperationError({
                    message: "MCP tool channel_post requires a non-empty channelId",
                  });
                }
                const body = stringConfigValue(args.body);
                if (!body) {
                  return yield* new J3OperationError({
                    message: "MCP tool channel_post requires a non-empty body",
                  });
                }
                const channels = Option.getOrUndefined(
                  yield* Effect.serviceOption(ChannelOrchestratorService),
                );
                if (!channels) {
                  return yield* new J3OperationError({
                    message: "Channel service is unavailable for mcp_tool channel_post",
                  });
                }
                const posted = yield* channels.postMessage({
                  channelId,
                  body,
                  senderKind: "agent",
                  senderId: graph.agentId ?? "graph",
                });
                return {
                  toolName,
                  args,
                  status: "executed" as const,
                  result: {
                    messageId: posted.message.id,
                    channelId,
                    wakeAgentIds: [...posted.wakeAgentIds],
                  },
                };
              }
              case "inbox_ping_user": {
                const summary =
                  stringConfigValue(args.summary) ??
                  stringConfigValue(args.title) ??
                  stringConfigValue(args.body);
                if (!summary) {
                  return yield* new J3OperationError({
                    message: "MCP tool inbox_ping_user requires a non-empty summary",
                  });
                }
                const channelId =
                  stringConfigValue(args.channelId) ??
                  graph.projectId ??
                  (graph.agentId ? `thread_${graph.agentId}` : `graph_${graph.id}`);
                const agentId = stringConfigValue(args.agentId) ?? graph.agentId ?? "routine";
                const item = yield* inbox.pingUserInbox({ channelId, agentId, summary });
                return {
                  toolName,
                  args,
                  status: "executed" as const,
                  result: {
                    inboxItemId: item.id,
                    channelId: item.channelId,
                    agentId: item.agentId,
                    summary: item.summary,
                  },
                };
              }
              default:
                return yield* new J3OperationError({
                  message: `Unsupported or unconfigured mcp_tool: ${toolName}`,
                });
            }
          });
        }
        case "browser": {
          const rawAction = typeof config.action === "string" ? config.action.trim() : "open";
          const action =
            rawAction === "snapshot" ||
            rawAction === "extract" ||
            rawAction === "upload" ||
            rawAction === "script"
              ? rawAction
              : "open";
          const url = typeof config.url === "string" ? renderTemplate(config.url, context) : "";
          return Effect.gen(function* () {
            const profileId = yield* resolveBrowserProfileId(graph, config);
            const cwd =
              typeof config.cwd === "string" && config.cwd.length > 0 ? config.cwd : undefined;
            const timeoutSec =
              typeof config.timeoutSec === "number" ? config.timeoutSec : undefined;
            const timeoutMs =
              timeoutSec !== undefined && timeoutSec > 0 ? timeoutSec * 1000 : 60_000;
            const env = {
              J3_BROWSER_PROFILE_ID: profileId,
              J3_BROWSER_URL: url,
              J3_BROWSER_ACTION: action,
            };
            if (config.command !== undefined) {
              const rawCommand = config.command;
              let command: ReadonlyArray<string>;
              if (
                Array.isArray(rawCommand) &&
                rawCommand.length > 0 &&
                rawCommand.every((part): part is string => typeof part === "string")
              ) {
                command = rawCommand.map((part) => renderTemplate(part, context));
              } else if (typeof rawCommand === "string" && rawCommand.trim().length > 0) {
                command = ["sh", "-c", renderTemplate(rawCommand, context)];
              } else {
                return yield* new J3OperationError({
                  message: `Browser node ${node.id} has invalid command argv`,
                });
              }
              const { stdout, stderr } = yield* runArgv(command, cwd, timeoutMs, env);
              const parsedJson = tryParseStructuredJson(stdout);
              return {
                profileId,
                url,
                action,
                ok: true,
                exitCode: 0,
                stdout,
                stderr,
                ...(parsedJson !== undefined ? { json: parsedJson } : {}),
              };
            }
            const script =
              typeof config.script === "string" ? renderTemplate(config.script, context) : "";
            if (script.trim().length > 0) {
              const { stdout, stderr } = yield* runArgv(
                ["node", "-e", script],
                cwd,
                timeoutMs,
                env,
              );
              const parsedJson = tryParseStructuredJson(stdout);
              return {
                profileId,
                url,
                action,
                ok: true,
                exitCode: 0,
                stdout,
                stderr,
                ...(parsedJson !== undefined ? { json: parsedJson } : {}),
              };
            }
            if (action === "script") {
              return yield* new J3OperationError({
                message:
                  "Browser node with action 'script' requires config.script or config.command",
              });
            }
            const trimmedUrl = url.trim();
            if (
              (action === "open" || action === "snapshot" || action === "extract") &&
              (trimmedUrl.startsWith("http://") || trimmedUrl.startsWith("https://"))
            ) {
              const page = yield* fetchBrowserPage(trimmedUrl);
              return {
                profileId,
                url,
                action,
                ok: true,
                status: page.status,
                title: page.title,
                text: page.text,
                contentType: page.contentType,
              };
            }
            if (trimmedUrl.length === 0) {
              return yield* new J3OperationError({
                message: "Browser node requires config.url or config.command",
              });
            }
            return yield* new J3OperationError({
              message: `Browser node ${node.id} cannot perform action '${action}' for ${url} without config.command or config.script`,
            });
          });
        }
        case "inbox_notify": {
          const titleSource =
            typeof config.title === "string" && config.title.trim().length > 0
              ? config.title
              : node.label;
          const title =
            renderTemplate(titleSource, context).trim() || graph.name || "Graph notification";
          const bodySource =
            typeof config.body === "string"
              ? config.body
              : typeof config.summary === "string"
                ? config.summary
                : "";
          const body = bodySource.length > 0 ? renderTemplate(bodySource, context).trim() : "";
          const summary = body.length > 0 ? `${title}: ${body}` : title;
          const severitySource = typeof config.severity === "string" ? config.severity.trim() : "";
          const severity = severitySource.length > 0 ? severitySource : "info";
          const channelId =
            stringConfigValue(config.channelId) ??
            graph.projectId ??
            (graph.agentId ? `thread_${graph.agentId}` : `graph_${graph.id}`);
          const agentId = graph.agentId ?? "routine";
          return Effect.gen(function* () {
            yield* inbox.pingUserInbox({ channelId, agentId, summary });
            return { notified: true, summary, severity };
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
        case "condition": {
          return Effect.try({
            try: () => evaluateConditionNode(node, context),
            catch: (cause) =>
              isJ3OperationError(cause)
                ? cause
                : toOpError(`Condition node ${node.id} failed`)(cause),
          });
        }
        case "agent": {
          const agentId = stringConfigValue(config.agentId) ?? graph.agentId ?? "";
          if (agentId.length === 0) {
            return Effect.fail(
              new J3OperationError({ message: `Agent node ${node.id} requires an agentId` }),
            );
          }
          const promptTemplate =
            typeof config.promptTemplate === "string" ? config.promptTemplate : "";
          const renderedPrompt = renderTemplate(promptTemplate, context);
          const rendered = `[Routine: ${graph.name}]\n${renderedPrompt}${buildStructuredOutputFooter(node)}`;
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
            const outputSchema = toThreadOutputSchema(node, config);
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
            if (config.waitForReply === false) {
              return {
                dispatch: "thread",
                threadId: String(threadId),
                runId: String(sent.run.id),
                messageId: String(sent.message.id),
                delivery: sent.delivery,
              };
            }
            const timeoutMs =
              typeof config.timeoutMs === "number" && config.timeoutMs > 0
                ? config.timeoutMs
                : 120_000;
            const waited = yield* threads
              .waitForThread({ projectId, threadId, runId: sent.run.id, timeoutMs })
              .pipe(Effect.mapError(toOpError(`Agent node ${node.id} could not wait for reply`)));
            let run = waited.run;
            if (waited.timedOut || run === null || run.status !== "completed") {
              return yield* new J3OperationError({
                message: `Agent node ${node.id} ${
                  waited.timedOut
                    ? "timed out waiting for reply"
                    : `ended with status ${run?.status ?? "unknown"}`
                }`,
              });
            }
            if (outputSchema && run.output === undefined) {
              const followed = yield* threads
                .waitForThread({
                  projectId,
                  threadId,
                  runId: run.id,
                  untilOutput: true,
                  timeoutMs: 2_000,
                })
                .pipe(Effect.orElseSucceed(() => null));
              if (followed?.run != null) run = followed.run;
            }
            const records = yield* threads
              .getProjectThreadRecords({ projectId, threadId }, ["messages"], {
                runIds: [run.id],
              })
              .pipe(Effect.mapError(toOpError(`Agent node ${node.id} could not read reply`)));
            const replyText = (
              records.messages.filter((message) => message.role === "assistant").at(-1)?.text ?? ""
            ).trim();
            const structured =
              run.output?.value !== undefined ? run.output.value : extractJsonFromText(replyText);
            return {
              ...(isPlainRecord(structured) ? structured : {}),
              json: structured ?? null,
              reply: replyText,
              text: replyText,
              dispatch: "thread",
              threadId: String(threadId),
              runId: String(sent.run.id),
              messageId: String(sent.message.id),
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

    const edgeSourcePort = (
      edge: J3GraphEdge,
    ): { readonly port: string; readonly explicitPort: boolean } | null => {
      if (typeof edge.fromPort === "string" && edge.fromPort.trim().length > 0) {
        return { port: edge.fromPort.trim(), explicitPort: true };
      }
      const legacyCondition = (edge as J3GraphEdge & { readonly condition?: unknown }).condition;
      if (typeof legacyCondition === "string" && legacyCondition.trim().length > 0) {
        return { port: legacyCondition.trim(), explicitPort: true };
      }
      if (typeof edge.branch === "string" && edge.branch.trim().length > 0) {
        return { port: edge.branch.trim(), explicitPort: false };
      }
      return null;
    };

    const isEdgeActive = (
      edge: J3GraphEdge,
      sourceNode: J3GraphNode,
      sourceState: J3GraphNodeRunState,
    ): boolean => {
      if (sourceState.status !== "succeeded") return false;
      const sourcePort = edgeSourcePort(edge);
      if (sourceNode.kind === "condition" || sourceNode.kind === "gate") {
        const output = sourceState.output;
        const passed = isPlainRecord(output)
          ? sourceNode.kind === "condition"
            ? output.passed === true
            : output.matched === true
          : false;
        const selectedBranches =
          isPlainRecord(output) && Array.isArray(output.selectedBranches)
            ? output.selectedBranches.filter(
                (branch): branch is string => typeof branch === "string",
              )
            : [];
        if (!sourcePort) return passed;
        const port = sourcePort.port;
        if (port === "true" || port === "yes" || port === "on") return passed;
        if (port === "false" || port === "no" || port === "off") return !passed;
        if (port === "out" || port === "default") return passed;
        return selectedBranches.includes(port);
      }
      if (!sourcePort) return true;
      if (sourcePort.explicitPort) {
        return sourcePort.port !== "error";
      }
      if (sourcePort.port === "true" || sourcePort.port === "default") {
        return true;
      }
      const output = sourceState.output;
      if (isPlainRecord(output) && Array.isArray(output.selectedBranches)) {
        return output.selectedBranches.includes(sourcePort.port);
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
          const titleSource =
            stringConfigValue(node.config.prompt) ??
            stringConfigValue(node.config.title) ??
            node.label;
          const title = renderTemplate(titleSource, context).trim() || node.label;
          const descriptionSource = stringConfigValue(node.config.description);
          const description =
            descriptionSource !== undefined
              ? renderTemplate(descriptionSource, context).trim() || undefined
              : undefined;
          const channelId =
            typeof node.config.channelId === "string" && node.config.channelId.trim().length > 0
              ? node.config.channelId.trim()
              : (graph.projectId ??
                (graph.agentId ? `thread_${graph.agentId}` : `graph_${graph.id}`));
          const flowRef = `flow:${graph.id}?run=${run.id}&node=${node.id}`;
          const approvalSummary =
            description !== undefined
              ? `Approval requested: ${title} (${description}) [${flowRef}]`
              : `Approval requested: ${title} [${flowRef}]`;
          yield* inbox.pingUserInbox({
            channelId,
            agentId: graph.agentId ?? "system",
            summary: approvalSummary,
          });
          yield* inbox.recordActivity({
            channelId,
            actor: graph.agentId ?? "graph",
            eventType: "graph_approval_requested",
            summary: approvalSummary,
            refUri: flowRef,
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

    const runGraphInternal = Effect.fn("GraphService.runGraph")(function* (
      graphId: string,
      options:
        | {
            readonly triggerKind?: string;
            readonly input?: Readonly<Record<string, unknown>>;
          }
        | undefined,
      startedAtOverride?: string,
    ) {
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
      const now = startedAtOverride ?? new Date().toISOString();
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
    });

    const runGraph: GraphServiceShape["runGraph"] = (graphId, options) =>
      runGraphInternal(graphId, options);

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

    const lastFiredMinuteKey = new Map<string, number>();

    const tickScheduledGraphs: GraphServiceShape["tickScheduledGraphs"] = Effect.fn(
      "GraphService.tickScheduledGraphs",
    )(function* (now) {
      const date = now ?? new Date();
      const minuteKey = Math.floor(date.getTime() / 60_000);
      const minuteStartIso = new Date(minuteKey * 60_000).toISOString();
      const graphList = yield* listGraphs();
      const triggered: string[] = [];
      for (const graph of graphList) {
        if (!graph.enabled) continue;
        const cronTriggers = graph.nodes.filter(
          (node) => node.kind === "trigger" && node.config.triggerKind === "cron",
        );
        if (cronTriggers.length === 0) continue;
        const matched = cronTriggers.some((trigger) => {
          const cron = typeof trigger.config.cron === "string" ? trigger.config.cron : "";
          if (cron.trim().length === 0) return false;
          const timezone =
            typeof trigger.config.timezone === "string" ? trigger.config.timezone : undefined;
          return matchesCronExpression(cron, date, timezone);
        });
        if (!matched) continue;
        if (lastFiredMinuteKey.get(graph.id) === minuteKey) continue;
        const existing = yield* sql<{ readonly id: string }>`
          SELECT id FROM j3_graph_runs
          WHERE graph_id = ${graph.id}
            AND trigger_kind = 'cron'
            AND started_at >= ${minuteStartIso}
          LIMIT 1
        `.pipe(Effect.mapError(toOpError("Failed to check scheduled graph runs")));
        if (existing.length > 0) {
          lastFiredMinuteKey.set(graph.id, minuteKey);
          continue;
        }
        lastFiredMinuteKey.set(graph.id, minuteKey);
        triggered.push(graph.id);
      }
      const startedAt = date.toISOString();
      yield* Effect.forEach(
        triggered,
        (graphId) => runGraphInternal(graphId, { triggerKind: "cron" }, startedAt),
        { concurrency: "unbounded", discard: true },
      );
      return triggered;
    });

    const startScheduler: GraphServiceShape["startScheduler"] = (intervalMs = 30_000) =>
      Effect.forkScoped(
        tickScheduledGraphs().pipe(
          Effect.catchCause((cause) => Effect.logWarning("Graph scheduler tick failed", { cause })),
          Effect.repeat(Schedule.spaced(Duration.millis(Math.max(100, Math.floor(intervalMs))))),
        ),
      ).pipe(Effect.asVoid);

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
      tickScheduledGraphs,
      startScheduler,
    };
  }),
);
