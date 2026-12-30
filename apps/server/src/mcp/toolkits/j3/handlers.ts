import {
  DEFAULT_J3_AGENT_PERMISSIONS,
  type J3Artifact,
  type J3BoardCompiledLayout,
  type J3GraphNode,
  type J3OperationError,
  OrchestratorMcpFailure,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import { AgentRegistryService, normalizeAgentHandle } from "../../../j3/AgentRegistryService.ts";
import { ArtifactService, artifactRefUri } from "../../../j3/ArtifactService.ts";
import {
  ChannelOrchestratorService,
  computeNextAgentHopCount,
} from "../../../j3/ChannelOrchestratorService.ts";
import { GraphService } from "../../../j3/GraphService.ts";
import { HeadlessVerifyService } from "../../../j3/HeadlessVerifyService.ts";
import { InboxActivityService } from "../../../j3/InboxActivityService.ts";
import { OptMemService } from "../../../j3/OptMemService.ts";
import { QueueService } from "../../../j3/QueueService.ts";
import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import { RefGraphService } from "../../../j3/RefGraphService.ts";
import { RoomService } from "../../../j3/RoomService.ts";
import { SemanticBoardService } from "../../../j3/SemanticBoardService.ts";
import {
  getJ3EffectivePolicy,
  resolveJ3BotId,
  setJ3ThreadContextPart,
} from "../../../j3/threadContext.ts";
import { ThreadWorkspaceService } from "../../../project/ThreadWorkspaceService.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { J3Toolkit } from "./tools.ts";

const RECENT_MESSAGES = 50;

const isToolFailure = Schema.is(OrchestratorMcpFailure);
const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const failing = <A, E, R>(effect: Effect.Effect<A, E | J3OperationError, R>) =>
  effect.pipe(
    Effect.mapError((error) =>
      isToolFailure(error)
        ? error
        : invalid(error instanceof Error ? error.message : String(error)),
    ),
  );

const callerId = McpInvocationContext.McpInvocationContext.pipe(
  Effect.flatMap((scope) => McpInvocationContext.requireThreadScope(scope, "This tool")),
  Effect.map((scope) => resolveJ3BotId(String(scope.thread.threadId))),
);

const callerPermissions = Effect.fn("J3Tools.callerPermissions")(function* () {
  const threadId = yield* callerId;
  return getJ3EffectivePolicy(threadId)?.permissions ?? DEFAULT_J3_AGENT_PERMISSIONS;
});

const askPermission = (permission: string, action: string) =>
  McpClientInput.askApproval({
    key: "j3_permission",
    state: `j3:${permission}:${action}`,
    message: `Allow this agent to ${action}?`,
    requireShown: true,
  });

const requirePermission = Effect.fn("J3Tools.requirePermission")(function* (
  permission: "manageRoomsAndSharing" | "modifyOtherAgents" | "spawnSubagents",
  action: string,
) {
  const permissions = yield* callerPermissions();
  const decision = permissions[permission];
  if (decision === "allow") return;
  if (decision === "deny") {
    return yield* invalid(
      `Permission denied: ${permission} is disabled for this agent, so it cannot ${action}.`,
    );
  }
  const approval = yield* askPermission(permission, action);
  if (approval === "accepted") return;
  if (approval === "asked") {
    return yield* invalid(
      `Approval requested: waiting for the user to allow this agent to ${action}.`,
    );
  }
  if (approval === "declined" || approval === "unconfirmed") {
    return yield* invalid(`User declined permission to ${action}.`);
  }
  return yield* invalid(
    `Approval required: ${permission} is set to ask for this agent, so it cannot ${action} without user approval. Ask the user to allow it in Agent Config -> Permissions.`,
  );
});

const GLOBAL_MEMORY_TREE_ID = "mem_global";

const memoryTreeId = Effect.fn("J3Tools.memoryTreeId")(function* (
  scope: "local" | "global" | undefined,
  room: string | undefined,
  action: "read" | "write",
) {
  if (scope !== "global") return (yield* place(room)).treeId;
  const permissions = yield* callerPermissions();
  const globalMemory = permissions.globalMemory;
  if (action === "read") {
    if (globalMemory === "deny") {
      return yield* invalid(
        "Permission denied: globalMemory is disabled for this agent, so it cannot read Global OptMem (tree mem_global). Ask the user to allow globalMemory in Agent Config -> Permissions.",
      );
    }
    return GLOBAL_MEMORY_TREE_ID;
  }
  if (globalMemory === "allow") return GLOBAL_MEMORY_TREE_ID;
  if (globalMemory === "deny") {
    return yield* invalid(
      "Permission denied: globalMemory is disabled for this agent, so it cannot write to Global OptMem (tree mem_global). Ask the user to allow it in Agent Config -> Permissions.",
    );
  }
  if (globalMemory === "ask") {
    const action = "write to Global OptMem (tree mem_global)";
    const approval = yield* askPermission("globalMemory", action);
    if (approval === "accepted") return GLOBAL_MEMORY_TREE_ID;
    if (approval === "asked") {
      return yield* invalid(
        `Approval requested: waiting for the user to allow this agent to ${action}.`,
      );
    }
    if (approval === "declined" || approval === "unconfirmed") {
      return yield* invalid(`User declined permission to ${action}.`);
    }
    return yield* invalid(
      "Approval required: globalMemory is set to ask for this agent. Ask the user for permission to write Global OptMem (tree mem_global), or have the user enable Global OptMem write in Agent Config -> Permissions.",
    );
  }
  return yield* invalid(
    "Permission denied: globalMemory is read-only for this agent, so it cannot write to Global OptMem (tree mem_global). Ask the user for permission or have the user enable Global OptMem write in Agent Config -> Permissions.",
  );
});

const roomsOf = Effect.fn("J3Tools.roomsOf")(function* (threadId: string) {
  const channels = yield* ChannelOrchestratorService;
  const [groupRooms, subagentRooms, agentDmRooms] = yield* Effect.all([
    channels.listChannels({ kind: "group" }),
    channels.listChannels({ kind: "subagent" }),
    channels.listChannels({ kind: "agent_dm" }),
  ]);
  const rooms = [...groupRooms, ...subagentRooms, ...agentDmRooms];
  const parentChannelId = `thread_${threadId}`;
  const joined = yield* Effect.forEach(rooms, (room) =>
    room.kind === "subagent" && room.parentChannelId === parentChannelId
      ? Effect.succeed(true)
      : channels
          .listMembers(room.id)
          .pipe(Effect.map((members) => members.some((member) => member.memberId === threadId))),
  );
  return rooms.filter((_, index) => joined[index]);
});

const findRoom = Effect.fn("J3Tools.findRoom")(function* (threadId: string, name: string) {
  const wanted = name.replace(/^#/, "").toLowerCase();
  const rooms = yield* roomsOf(threadId);
  const room = rooms.find(
    (candidate) => candidate.id === name || candidate.title.toLowerCase() === wanted,
  );
  return (
    room ??
    (yield* invalid(
      rooms.length === 0
        ? "You are in no rooms."
        : `You are not in #${wanted}. Your rooms: ${rooms.map(({ title }) => `#${title}`).join(", ")}.`,
    ))
  );
});

/** What the plugin panels key their content by: the calling chat, or a room it is in. */
const place = Effect.fn("J3Tools.place")(function* (room: string | undefined) {
  const threadId = yield* callerId;
  const channelId =
    room === undefined ? `thread_${threadId}` : (yield* findRoom(threadId, room)).id;
  return { threadId, channelId, boardId: `board_${channelId}`, treeId: `mem_${channelId}` };
});

const resolveAgentTarget = Effect.fn("J3Tools.resolveAgentTarget")(function* (agent: string) {
  const agents = yield* AgentRegistryService;
  const all = yield* agents.listAgents();
  const wanted = normalizeAgentHandle(agent);
  const bot = all.find(
    (candidate) => candidate.id === agent || normalizeAgentHandle(candidate.name) === wanted,
  );
  if (!bot) return yield* invalid(`Unknown agent ${agent}.`);
  return bot;
});

const isCallerOrSubagent = Effect.fn("J3Tools.isCallerOrSubagent")(function* (
  callerThreadId: string,
  targetId: string,
) {
  if (targetId === callerThreadId) return true;
  const threads = yield* ThreadManagementService;
  const shell = yield* threads
    .getThreadShell(ThreadId.make(targetId))
    .pipe(Effect.orElseSucceed(() => null));
  return shell?.lineage?.parentThreadId === ThreadId.make(callerThreadId);
});

const resolveRoutineAgentTarget = Effect.fn("J3Tools.resolveRoutineAgentTarget")(function* (
  ref: string,
) {
  const agents = yield* AgentRegistryService;
  const all = yield* agents.listAgents();
  const wanted = normalizeAgentHandle(ref);
  const bot = all.find(
    (candidate) => candidate.id === ref || normalizeAgentHandle(candidate.name) === wanted,
  );
  return bot?.id ?? ref;
});

const normalizeGraphAgentNodes = Effect.fn("J3Tools.normalizeGraphAgentNodes")(function* (
  nodes: ReadonlyArray<J3GraphNode>,
  callerThreadId: string,
  resolvedAgentId: string | null,
) {
  return yield* Effect.forEach(nodes, (node) =>
    Effect.gen(function* () {
      if (node.kind !== "agent") return node;
      const rawAgentId = node.config.agentId;
      const empty =
        rawAgentId === undefined ||
        rawAgentId === null ||
        (typeof rawAgentId === "string" && rawAgentId.trim().length === 0);
      if (empty) {
        return { ...node, config: { ...node.config, agentId: resolvedAgentId } };
      }
      if (typeof rawAgentId !== "string") return node;
      const targetId = yield* resolveRoutineAgentTarget(rawAgentId.trim());
      if (!(yield* isCallerOrSubagent(callerThreadId, targetId))) {
        yield* requirePermission("modifyOtherAgents", "ping another agent from a routine");
      }
      return node;
    }),
  );
});

const workingSetTarget = Effect.fn("J3Tools.workingSetTarget")(function* (
  room: string | undefined,
  agent: string | undefined,
) {
  if (room !== undefined && agent !== undefined) {
    return yield* invalid("Pass either `room` or `agent`, not both.");
  }
  if (agent !== undefined) {
    const bot = yield* resolveAgentTarget(agent);
    return { channelId: `thread_${bot.id}`, agentId: bot.id };
  }
  const { channelId } = yield* place(room);
  return { channelId, agentId: undefined };
});

const syncAgentWorkingSet = Effect.fn("J3Tools.syncAgentWorkingSet")(function* (
  channelId: string,
  agentId: string | undefined,
) {
  if (agentId === undefined) return;
  const toc = yield* (yield* RefGraphService).buildWorkingSetToc(channelId);
  setJ3ThreadContextPart(agentId, "working_set", toc);
});

const directChannelForThread = Effect.fn("J3Tools.directChannelForThread")(function* (
  threadId: string,
) {
  const channels = yield* ChannelOrchestratorService;
  const existing = (yield* channels.listChannels({ kind: "direct" })).find(
    (channel) => channel.t3ThreadId === threadId,
  );
  const channel =
    existing ??
    (yield* channels.createChannel({
      kind: "direct",
      title: threadId,
      t3ThreadId: threadId,
      defaultAgentId: threadId,
      agentIds: [threadId],
    }));
  if (existing) {
    const members = yield* channels.listMembers(existing.id);
    if (!members.some((member) => member.memberKind === "agent" && member.memberId === threadId)) {
      yield* channels.addMember({
        channelId: existing.id,
        memberKind: "agent",
        memberId: threadId,
      });
    }
  }
  return channel;
});

const summaryOf = (artifact: J3Artifact) => ({
  ref: artifactRefUri(artifact.kind, artifact.slug),
  title: artifact.title,
  kind: artifact.kind,
  version: artifact.version,
  updatedAt: artifact.updatedAt,
});

const boardView = ({ nodes, edges }: J3BoardCompiledLayout) => ({
  nodes: nodes.map(({ node }) => ({
    id: node.id,
    label: node.label,
    kind: node.kind,
    group: node.parentGroupId,
    status: node.status,
    ref: node.refUri,
  })),
  edges: edges.map((edge) => ({
    id: edge.id,
    from: edge.fromNodeId,
    to: edge.toNodeId,
    label: edge.label,
  })),
});

const slugOf = (ref: string) => ref.replace(/^(art|adr):/, "");

export const layer = McpToolAccess.toLayer(J3Toolkit, {
  artifact_read: McpToolAccess.readsAsCaller(({ ref, room }) =>
    Effect.gen(function* () {
      const artifacts = yield* ArtifactService;
      if (ref === undefined) {
        const { channelId } = yield* place(room);
        const listed = yield* artifacts.listArtifacts(channelId);
        return { artifacts: listed.map(summaryOf), content: null };
      }
      const artifact = yield* artifacts.getArtifact(slugOf(ref));
      if (artifact === null) return yield* invalid(`No artifact ${ref}.`);
      return { artifacts: [summaryOf(artifact)], content: artifact.content };
    }).pipe(failing),
  ),
  artifact_create: McpToolAccess.actsAsCaller(({ title, content, kind, room }) =>
    Effect.gen(function* () {
      const { threadId, channelId } = yield* place(room);
      const artifacts = yield* ArtifactService;
      return summaryOf(
        yield* artifacts.createArtifact({
          channelId,
          title,
          content,
          author: threadId,
          ...(kind === undefined ? {} : { kind }),
        }),
      );
    }).pipe(failing),
  ),
  artifact_patch: McpToolAccess.actsAsCaller(({ ref, expectedVersion, content, title }) =>
    Effect.gen(function* () {
      const artifacts = yield* ArtifactService;
      return summaryOf(
        yield* artifacts.patchArtifact({
          idOrSlug: slugOf(ref),
          expectedVersion,
          content,
          author: yield* callerId,
          ...(title === undefined ? {} : { title }),
        }),
      );
    }).pipe(failing),
  ),
  artifact_history: McpToolAccess.readsAsCaller(({ ref }) =>
    Effect.gen(function* () {
      const artifacts = yield* ArtifactService;
      const artifact = yield* artifacts.getArtifact(slugOf(ref));
      if (artifact === null) return yield* invalid(`No artifact ${ref}.`);
      return { revisions: yield* artifacts.listRevisions(artifact.id) };
    }).pipe(failing),
  ),
  artifact_export: McpToolAccess.actsAsCaller(({ ref, targetPath }) =>
    Effect.gen(function* () {
      const result = yield* (yield* ArtifactService).exportArtifactToFile(slugOf(ref), targetPath);
      return { artifact: summaryOf(result.artifact), writtenPath: result.writtenPath };
    }).pipe(failing),
  ),
  board_read: McpToolAccess.readsAsCaller(({ room }) =>
    Effect.gen(function* () {
      const { boardId } = yield* place(room);
      return boardView(yield* (yield* SemanticBoardService).compileLayout(boardId));
    }).pipe(failing),
  ),
  board_edit: McpToolAccess.actsAsCaller(({ add, update, connect, actions, remove, room }) =>
    Effect.gen(function* () {
      const { boardId } = yield* place(room);
      const boards = yield* SemanticBoardService;
      const layout = yield* boards.compileLayout(boardId);
      const existing = new Set(layout.nodes.map(({ node }) => node.id));
      const existingEdges = new Set(layout.edges.map((edge) => edge.id));
      const keys = new Map<string, string>();
      const known = new Set([...existing, ...(add ?? []).flatMap(({ key }) => key ?? [])]);
      const named = [
        ...[...(add ?? []), ...(update ?? [])].flatMap(({ group }) => group ?? []),
        ...(connect ?? []).flatMap(({ from, to }) => [from, to]),
      ];
      // Checked first, so a wrong id leaves the board as it was.
      const unknown = [
        ...named.filter((id) => !known.has(id)),
        ...[...(update ?? []).map(({ id }) => id), ...(remove ?? [])].filter(
          (id) => !existing.has(id),
        ),
        ...(actions ?? []).flatMap((action) => {
          if (action.action === "pin") {
            return known.has(action.nodeId) ? [] : [action.nodeId];
          }
          return existingEdges.has(action.edgeId) ? [] : [action.edgeId];
        }),
      ];
      if (unknown.length > 0) {
        return yield* invalid(
          `Not on this board: ${[...new Set(unknown)].join(", ")}. Nothing was changed.`,
        );
      }
      const idOf = (id: string) => keys.get(id) ?? id;
      const added: Array<{ readonly id: string; readonly group: string }> = [];
      for (const { key, label, kind, group, status, ref, x, y } of add ?? []) {
        const node = yield* boards.addNode({
          boardId,
          label,
          ...(kind === undefined ? {} : { kind }),
          ...(status === undefined ? {} : { status }),
          ...(ref === undefined ? {} : { refUri: ref }),
        });
        if (x !== undefined && y !== undefined) {
          yield* boards.pinNodePosition({ id: node.id, x, y });
        }
        if (key !== undefined) keys.set(key, node.id);
        if (group !== undefined) added.push({ id: node.id, group });
      }
      // A group may be added after its members, so they join it once every key has an id.
      for (const { id, group } of added) {
        yield* boards.updateNode({ id, parentGroupId: idOf(group) });
      }
      for (const { id, label, kind, group, status, ref } of update ?? []) {
        yield* boards.updateNode({
          id,
          ...(label === undefined ? {} : { label }),
          ...(kind === undefined ? {} : { kind }),
          ...(group === undefined ? {} : { parentGroupId: idOf(group) }),
          ...(status === undefined ? {} : { status }),
          ...(ref === undefined ? {} : { refUri: ref }),
        });
      }
      for (const { from, to, label } of connect ?? []) {
        yield* boards.connect({
          boardId,
          fromNodeId: idOf(from),
          toNodeId: idOf(to),
          ...(label === undefined ? {} : { label }),
        });
      }
      for (const action of actions ?? []) {
        if (action.action === "pin") {
          yield* boards.pinNodePosition({
            id: idOf(action.nodeId),
            x: action.x,
            y: action.y,
          });
        } else if (action.action === "disconnect") {
          yield* boards.disconnect(action.edgeId);
        } else {
          yield* boards.updateEdge({ id: action.edgeId, label: action.label });
        }
      }
      for (const id of remove ?? []) yield* boards.removeNode(id);
      return boardView(yield* boards.compileLayout(boardId));
    }).pipe(failing),
  ),
  graph_list: McpToolAccess.readsAsCaller(({ agentId, projectId }) =>
    Effect.gen(function* () {
      const graphs = yield* GraphService;
      return {
        graphs: yield* graphs.listGraphs({
          ...(agentId === undefined ? {} : { agentId }),
          ...(projectId === undefined ? {} : { projectId }),
        }),
      };
    }).pipe(failing),
  ),
  graph_create: McpToolAccess.actsAsCaller(
    ({ id, name, description, enabled, kind, agentId, projectId, nodes, edges }) =>
      Effect.gen(function* () {
        const graphs = yield* GraphService;
        const callerThreadId = yield* callerId;
        if (id !== undefined) {
          const existing = yield* graphs.getGraph(id);
          if (existing?.agentId && existing.agentId !== callerThreadId) {
            yield* requirePermission("modifyOtherAgents", "modify another agent's routine");
          }
          const nextAgentId =
            agentId === undefined ? (existing?.agentId ?? callerThreadId) : agentId;
          if (nextAgentId !== callerThreadId) {
            yield* requirePermission(
              "modifyOtherAgents",
              "create or modify a routine for another agent",
            );
          }
          const normalizedNodes =
            nodes === undefined
              ? undefined
              : yield* normalizeGraphAgentNodes(nodes, callerThreadId, nextAgentId);
          return yield* graphs.updateGraph(id, {
            ...(name === undefined ? {} : { name }),
            ...(description === undefined ? {} : { description }),
            ...(enabled === undefined ? {} : { enabled }),
            ...(kind === undefined ? {} : { kind }),
            ...(agentId === undefined ? {} : { agentId }),
            ...(projectId === undefined ? {} : { projectId }),
            ...(normalizedNodes === undefined ? {} : { nodes: normalizedNodes }),
            ...(edges === undefined ? {} : { edges }),
          });
        }
        if (name === undefined || nodes === undefined || edges === undefined) {
          return yield* invalid(
            "Pass `name`, `nodes`, and `edges` to create a graph, or `id` to update an existing graph.",
          );
        }
        const resolvedAgentId = agentId === undefined ? callerThreadId : agentId;
        if (resolvedAgentId !== callerThreadId) {
          yield* requirePermission(
            "modifyOtherAgents",
            "create or modify a routine for another agent",
          );
        }
        const normalizedNodes = yield* normalizeGraphAgentNodes(
          nodes,
          callerThreadId,
          resolvedAgentId,
        );
        return yield* graphs.createGraph({
          name,
          nodes: normalizedNodes,
          edges,
          agentId: resolvedAgentId,
          ...(description === undefined ? {} : { description }),
          ...(enabled === undefined ? {} : { enabled }),
          ...(kind === undefined ? {} : { kind }),
          ...(projectId === undefined ? {} : { projectId }),
        });
      }).pipe(failing),
  ),
  graph_run: McpToolAccess.actsAsCaller(({ graphId, triggerKind, input }) =>
    Effect.gen(function* () {
      const graphs = yield* GraphService;
      return yield* graphs.runGraph(graphId, {
        ...(triggerKind === undefined ? {} : { triggerKind }),
        ...(input === undefined ? {} : { input }),
      });
    }).pipe(failing),
  ),
  graph_delete: McpToolAccess.actsAsCaller(({ id }) =>
    Effect.gen(function* () {
      const graphs = yield* GraphService;
      const callerThreadId = yield* callerId;
      const graph = yield* graphs.getGraph(id);
      if (graph && graph.agentId && graph.agentId !== callerThreadId) {
        yield* requirePermission("modifyOtherAgents", "delete another agent's routine");
      }
      yield* graphs.deleteGraph(id);
      return { ok: true as const };
    }).pipe(failing),
  ),
  graph_runs: McpToolAccess.readsAsCaller(({ graphId, runId, limit }) =>
    Effect.gen(function* () {
      const graphs = yield* GraphService;
      if (runId !== undefined) {
        const run = yield* graphs.getRun(runId);
        if (run === null) return yield* invalid(`No graph run ${runId}.`);
        return { run };
      }
      if (graphId === undefined) {
        return yield* invalid("Pass `graphId` to list runs or `runId` to read one run.");
      }
      return { runs: yield* graphs.listRuns(graphId, limit ?? 50) };
    }).pipe(failing),
  ),
  graph_resolve_approval: McpToolAccess.actsAsCaller(({ runId, nodeId, decision }) =>
    Effect.gen(function* () {
      const run = yield* (yield* GraphService).resolveApproval(runId, nodeId, decision);
      return { run };
    }).pipe(failing),
  ),
  queue_list: McpToolAccess.readsAsCaller(({ status, room }) =>
    Effect.gen(function* () {
      const { channelId } = yield* place(room);
      return { tasks: yield* (yield* QueueService).listTasks(channelId, status) };
    }).pipe(failing),
  ),
  queue_add: McpToolAccess.actsAsCaller(({ title, details, priority, ref, room }) =>
    Effect.gen(function* () {
      const { channelId } = yield* place(room);
      return yield* (yield* QueueService).addTask({
        channelId,
        title,
        ...(details === undefined ? {} : { details }),
        ...(priority === undefined ? {} : { priority }),
        ...(ref === undefined ? {} : { refUri: ref }),
      });
    }).pipe(failing),
  ),
  queue_claim: McpToolAccess.actsAsCaller(({ id }) =>
    Effect.gen(function* () {
      return yield* (yield* QueueService).claimTask(id, yield* callerId);
    }).pipe(failing),
  ),
  queue_update: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      return yield* (yield* QueueService).updateTask(input);
    }).pipe(failing),
  ),
  memo_wake: McpToolAccess.readsAsCaller(({ room, scope }) =>
    Effect.gen(function* () {
      const treeId = yield* memoryTreeId(scope, room, "read");
      const memory = yield* (yield* OptMemService).memoWake(treeId);
      return {
        context: memory.formattedContext,
        totalNotes: memory.totalEntries,
        needSummary: memory.pendingNapSpans,
      };
    }).pipe(failing),
  ),
  memo_note: McpToolAccess.actsAsCaller(({ content, room, scope }) =>
    Effect.gen(function* () {
      const threadId = yield* callerId;
      const treeId = yield* memoryTreeId(scope, room, "write");
      return yield* (yield* OptMemService).memoNote({ treeId, author: threadId, content });
    }).pipe(failing),
  ),
  memo_recall: McpToolAccess.readsAsCaller(({ query, mode, room, scope }) =>
    Effect.gen(function* () {
      const treeId = yield* memoryTreeId(scope, room, "read");
      const memory = yield* OptMemService;
      return {
        notes: yield* memory.memoRecall({
          treeId,
          query,
          ...(mode === undefined ? {} : { mode }),
        }),
      };
    }).pipe(failing),
  ),
  memo_zoom: McpToolAccess.readsAsCaller(({ lo, hi, room, scope }) =>
    Effect.gen(function* () {
      const treeId = yield* memoryTreeId(scope, room, "read");
      const { entries } = yield* (yield* OptMemService).memoZoom({ treeId, lo, hi });
      return { notes: entries };
    }).pipe(failing),
  ),
  memo_nap: McpToolAccess.actsAsCaller(({ lo, hi, summary, room, scope }) =>
    Effect.gen(function* () {
      const treeId = yield* memoryTreeId(scope, room, "write");
      const hasSpan = lo !== undefined || hi !== undefined;
      if (hasSpan && (lo === undefined || hi === undefined)) {
        return yield* invalid("Pass both `lo` and `hi`, or omit both to auto-summarize.");
      }
      return {
        nodes: yield* (yield* OptMemService).memoNap({
          treeId,
          ...(lo !== undefined && hi !== undefined ? { lo, hi } : {}),
          ...(summary === undefined ? {} : { summary }),
        }),
      };
    }).pipe(failing),
  ),
  memo_forget: McpToolAccess.actsAsCaller(({ lo, hi, room, scope }) =>
    Effect.gen(function* () {
      const treeId = yield* memoryTreeId(scope, room, "write");
      return { forgotten: yield* (yield* OptMemService).memoForget({ treeId, lo, hi }) };
    }).pipe(failing),
  ),
  channel_read: McpToolAccess.readsAsCaller(({ room }) =>
    Effect.gen(function* () {
      const threadId = yield* callerId;
      if (room === undefined) {
        const rooms = yield* roomsOf(threadId);
        return { rooms: rooms.map(({ title }) => `#${title}`), messages: [] };
      }
      const found = yield* findRoom(threadId, room);
      const channels = yield* ChannelOrchestratorService;
      const { bots } = yield* (yield* RoomService).snapshot();
      const messages = yield* channels.listMessages(found.id, threadId);
      return {
        rooms: [`#${found.title}`],
        messages: messages.slice(-RECENT_MESSAGES).map((message) => {
          const bot = bots.find(({ id }) => id === message.senderId);
          return {
            id: message.id,
            seq: message.seq,
            from: bot ? `@${bot.name}` : message.senderKind,
            body: message.body,
            at: message.createdAt,
          };
        }),
      };
    }).pipe(failing),
  ),
  channel_check_unread: McpToolAccess.readsAsCaller(({ room, ack }) =>
    Effect.gen(function* () {
      const threadId = yield* callerId;
      const found = yield* findRoom(threadId, room);
      const channels = yield* ChannelOrchestratorService;
      const { bots } = yield* (yield* RoomService).snapshot();
      const delta = yield* channels.compileAgentDelta(found.id, threadId);
      const latest = delta.entries.at(-1);
      if (ack !== false && latest !== undefined) {
        yield* channels.advanceAgentCursor(found.id, threadId, latest.messageId);
      }
      return {
        latestSeq: delta.latestSeq,
        messages: delta.entries.map((entry) => {
          const bot = bots.find(({ id }) => id === entry.senderId);
          return {
            id: entry.messageId,
            seq: entry.seq,
            from: bot ? `@${bot.name}` : entry.senderId,
            tag: entry.tag,
            body: entry.body,
            at: entry.createdAt,
          };
        }),
      };
    }).pipe(failing),
  ),
  schedule_check_inbox: McpToolAccess.actsAsCaller(({ room, afterSeconds, reason }) =>
    Effect.gen(function* () {
      const threadId = yield* callerId;
      const found = yield* findRoom(threadId, room);
      return yield* (yield* RoomService).scheduleCheckInbox({
        channelId: found.id,
        agentId: threadId,
        afterSeconds,
        ...(reason === undefined ? {} : { reason }),
      });
    }).pipe(failing),
  ),
  channel_post: McpToolAccess.actsAsCaller(({ room, body }) =>
    Effect.gen(function* () {
      const threadId = yield* callerId;
      const found = yield* findRoom(threadId, room);
      const latest = (yield* (yield* ChannelOrchestratorService).listMessages(
        found.id,
        threadId,
      )).at(-1);
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      const { wakeAgentIds } = yield* (yield* RoomService).post({
        channelId: found.id,
        body,
        senderKind: "agent",
        senderId: threadId,
        hopCount: computeNextAgentHopCount(latest, nowMs),
      });
      return { woke: wakeAgentIds.length };
    }).pipe(failing),
  ),
  channel_broadcast_whisper: McpToolAccess.actsAsCaller(({ messageId }) =>
    Effect.gen(function* () {
      yield* (yield* ChannelOrchestratorService).broadcastWhisper(messageId);
      return { ok: true as const };
    }).pipe(failing),
  ),
  channel_create: McpToolAccess.actsAsCaller(({ title, bots: requestedBots, projectId }) =>
    Effect.gen(function* () {
      yield* requirePermission("manageRoomsAndSharing", "create a room");
      const ownThreadId = yield* callerId;
      const rooms = yield* RoomService;
      const channels = yield* ChannelOrchestratorService;
      const registry = yield* AgentRegistryService;
      const ownBot = yield* rooms.makeBot(ownThreadId);
      const allBots = yield* registry.listAgents();
      const resolveBotId = (ref: string): string | null => {
        const clean = ref.replace(/^@/, "").trim().toLowerCase();
        const found = allBots.find(
          (candidate) => candidate.id === ref || candidate.name.toLowerCase() === clean,
        );
        return found?.id ?? null;
      };
      const memberIds = new Set<string>([ownBot.id]);
      for (const ref of requestedBots ?? []) {
        const id = resolveBotId(ref);
        if (id === null) return yield* invalid(`Unknown bot ${ref}.`);
        memberIds.add(id);
      }
      const created = yield* channels.createChannel({
        kind: "group",
        title: title.replace(/^#/, "").trim(),
        ...(projectId === undefined ? {} : { projectId }),
      });
      yield* channels.addMember({ channelId: created.id, memberKind: "user", memberId: "user" });
      for (const memberId of memberIds) {
        yield* channels.addMember({ channelId: created.id, memberKind: "agent", memberId });
      }
      return {
        channelId: created.id,
        title: created.title,
        memberIds: [...memberIds],
      };
    }).pipe(failing),
  ),
  channel_spawn_subchat: McpToolAccess.actsAsCaller(
    ({ title, bots, initialPrompt, includeCreator }) =>
      Effect.gen(function* () {
        const callerThreadId = yield* callerId;
        yield* requirePermission("spawnSubagents", "spawn a subchat");
        const registry = yield* AgentRegistryService;
        const allBots = yield* registry.listAgents();
        const agentIds = new Set<string>();
        for (const ref of bots ?? []) {
          const wanted = normalizeAgentHandle(ref);
          const target = allBots.find(
            (candidate) => candidate.id === ref || normalizeAgentHandle(candidate.name) === wanted,
          );
          if (!target) return yield* invalid(`Unknown bot ${ref}.`);
          agentIds.add(target.id);
        }
        const botsProvided = agentIds.size > 0;
        const includeCreatorFlag = includeCreator ?? !botsProvided;
        const memberIds = botsProvided ? [...agentIds] : [callerThreadId];
        const channel = yield* (yield* ChannelOrchestratorService).spawnSubchat({
          parentChannelId: `thread_${callerThreadId}`,
          title,
          agentIds: memberIds,
          ...(initialPrompt === undefined ? {} : { initialPrompt }),
          creatorAgentId: callerThreadId,
          includeCreator: includeCreatorFlag,
        });
        const returnedMemberIds =
          botsProvided && includeCreatorFlag
            ? [...new Set([...memberIds, callerThreadId])]
            : memberIds;
        return { channel, memberIds: returnedMemberIds };
      }).pipe(failing),
  ),
  channel_add_member: McpToolAccess.actsAsCaller(({ room, bot }) =>
    Effect.gen(function* () {
      const ownThreadId = yield* callerId;
      const found = yield* findRoom(ownThreadId, room);
      const registry = yield* AgentRegistryService;
      const allBots = yield* registry.listAgents();
      const clean = bot.replace(/^@/, "").trim().toLowerCase();
      const target = allBots.find(
        (candidate) => candidate.id === bot || candidate.name.toLowerCase() === clean,
      );
      if (!target) return yield* invalid(`Unknown bot ${bot}.`);
      yield* (yield* ChannelOrchestratorService).addMember({
        channelId: found.id,
        memberKind: "agent",
        memberId: target.id,
      });
      return { ok: true as const };
    }).pipe(failing),
  ),
  channel_join: McpToolAccess.actsAsCaller(({ room }) =>
    Effect.gen(function* () {
      const ownThreadId = yield* callerId;
      yield* requirePermission("manageRoomsAndSharing", `join room ${room}`);
      const rooms = yield* RoomService;
      const channels = yield* ChannelOrchestratorService;
      const allGroupRooms = yield* channels.listChannels({ kind: "group" });
      const clean = room.replace(/^#/, "").trim().toLowerCase();
      const found = allGroupRooms.find(
        (candidate) => candidate.id === room || candidate.title.toLowerCase() === clean,
      );
      if (!found) {
        return yield* invalid(
          `No room matches "${room}". Available rooms: ${
            allGroupRooms.map((r) => `#${r.title}`).join(", ") || "none"
          }.`,
        );
      }
      // Ensure this thread is registered so room pings and member lookups resolve it cleanly.
      const ownAgent = yield* rooms.makeBot(ownThreadId);
      yield* channels.addMember({
        channelId: found.id,
        memberKind: "agent",
        memberId: ownAgent.id,
      });
      return { channelId: found.id, title: found.title };
    }).pipe(failing),
  ),
  channel_delete: McpToolAccess.actsAsCaller(({ room }) =>
    Effect.gen(function* () {
      yield* requirePermission("manageRoomsAndSharing", "delete a room");
      const ownThreadId = yield* callerId;
      const found = yield* findRoom(ownThreadId, room);
      yield* (yield* RoomService).deleteRoom(found.id);
      return { ok: true as const };
    }).pipe(failing),
  ),
  channel_archive: McpToolAccess.actsAsCaller(({ channelId, archived, autoArchiveHours }) =>
    Effect.gen(function* () {
      const ownThreadId = yield* callerId;
      const channels = yield* ChannelOrchestratorService;
      const rooms = yield* RoomService;
      const existing = yield* channels.getChannel(channelId);
      if (existing === null) {
        return yield* invalid(`Room not found: ${channelId}.`);
      }
      if (
        existing.kind !== "subagent" &&
        existing.kind !== "group" &&
        existing.kind !== "agent_dm"
      ) {
        return yield* invalid("Only subagent, group, or agent_dm rooms can be archived.");
      }
      const isParent = existing.parentChannelId === `thread_${ownThreadId}`;
      const members = yield* channels.listMembers(existing.id);
      const isMember = members.some((member) => member.memberId === ownThreadId);
      if (!isParent && !isMember) {
        return yield* invalid(`You are not a member of room ${channelId}.`);
      }
      let current = existing;
      if (autoArchiveHours !== undefined) {
        current = yield* channels.setChannelAutoArchiveHours(existing.id, autoArchiveHours);
        if (archived === undefined) {
          return {
            channelId: current.id,
            title: current.title,
            archived: current.archivedAt !== null,
            archivedAt: current.archivedAt ?? null,
            autoArchiveAfterHours: current.autoArchiveAfterHours ?? null,
          };
        }
      }
      const nextArchived = archived ?? true;
      if (
        current.kind === "agent_dm" &&
        nextArchived &&
        current.creatorAgentId !== null &&
        current.creatorAgentId !== undefined &&
        current.creatorAgentId !== ownThreadId
      ) {
        const latest = (yield* channels.listMessages(current.id, ownThreadId)).at(-1);
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        yield* (yield* RoomService).post({
          channelId: current.id,
          body: "Ready to archive this 1:1 when you're done.",
          senderKind: "agent",
          senderId: ownThreadId,
          deliveryMode: "ping",
          targetAgentIds: [current.creatorAgentId],
          hopCount: computeNextAgentHopCount(latest, nowMs),
        });
        return {
          channelId: current.id,
          title: current.title,
          archived: false,
          archiveRequested: true,
          archivedAt: null,
          autoArchiveAfterHours: current.autoArchiveAfterHours ?? null,
        };
      }
      const updated = yield* rooms.archiveRoom(
        current.id,
        nextArchived,
        current.kind === "agent_dm"
          ? "The agent archived this DM."
          : "The agent archived this room.",
      );
      return {
        channelId: updated.id,
        title: updated.title,
        archived: updated.archivedAt !== null,
        archivedAt: updated.archivedAt ?? null,
        autoArchiveAfterHours: updated.autoArchiveAfterHours ?? null,
      };
    }).pipe(failing),
  ),
  agent_dm: McpToolAccess.actsAsCaller(({ targetAgent, message, autoArchiveHours }) =>
    Effect.gen(function* () {
      const ownThreadId = yield* callerId;
      const registry = yield* AgentRegistryService;
      const allBots = yield* registry.listAgents();
      const clean = targetAgent.replace(/^@+/, "").trim();
      const wanted = normalizeAgentHandle(targetAgent);
      const matchedBot = allBots.find(
        (candidate) =>
          candidate.id === clean ||
          candidate.name.toLowerCase() === clean.toLowerCase() ||
          normalizeAgentHandle(candidate.name) === wanted,
      );
      let targetAgentId = matchedBot?.id ?? null;
      if (targetAgentId === null) {
        const threads = yield* ThreadManagementService;
        const shell = yield* threads
          .getThreadShell(ThreadId.make(clean))
          .pipe(Effect.orElseSucceed(() => null));
        if (shell !== null && shell.deletedAt === null) {
          targetAgentId = String(shell.id);
        }
      }
      if (targetAgentId === null) {
        return yield* invalid(`Unknown agent ${targetAgent}.`);
      }
      if (targetAgentId === ownThreadId) {
        return yield* invalid("Cannot open an agent 1:1 DM with yourself.");
      }
      const rooms = yield* RoomService;
      const { channel, reused } = yield* rooms.openOrReuseAgentDm({
        creatorAgentId: ownThreadId,
        targetAgentId,
        ...(autoArchiveHours === undefined ? {} : { autoArchiveHours }),
      });
      const channels = yield* ChannelOrchestratorService;
      const latest = (yield* channels.listMessages(channel.id, ownThreadId)).at(-1);
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      const posted = yield* rooms.post({
        channelId: channel.id,
        body: message,
        senderKind: "agent",
        senderId: ownThreadId,
        deliveryMode: "ping",
        targetAgentIds: [targetAgentId],
        hopCount: computeNextAgentHopCount(latest, nowMs),
      });
      return {
        channelId: channel.id,
        title: channel.title,
        reused,
        autoArchiveAfterHours: channel.autoArchiveAfterHours ?? null,
        messageId: posted.message.id,
      };
    }).pipe(failing),
  ),
  channel_move_project: McpToolAccess.actsAsCaller(({ room, projectId }) =>
    Effect.gen(function* () {
      yield* requirePermission("manageRoomsAndSharing", "move a room to a project");
      const ownThreadId = yield* callerId;
      const found = yield* findRoom(ownThreadId, room);
      const moved = yield* (yield* ChannelOrchestratorService).moveChannelProject(
        found.id,
        projectId,
      );
      return { ok: true as const, channelId: moved.id, projectId };
    }).pipe(failing),
  ),
  bot_make: McpToolAccess.actsAsCaller(({ threadId, name, systemPrompt, projectId }) =>
    Effect.gen(function* () {
      const callerThreadId = yield* callerId;
      const targetId = threadId ? String(threadId) : callerThreadId;
      if (targetId !== callerThreadId) {
        yield* requirePermission("modifyOtherAgents", "modify another agent");
      }
      const agent = yield* (yield* RoomService).makeBot(targetId, {
        ...(name === undefined ? {} : { name }),
        ...(systemPrompt === undefined ? {} : { systemPrompt }),
      });
      if (typeof projectId === "string") {
        const workspace = yield* ThreadWorkspaceService;
        yield* workspace
          .moveWorkspaceWhenIdle({
            threadId: ThreadId.make(targetId),
            target: { type: "project", projectId },
            deferIfRunning: targetId === callerThreadId,
          })
          .pipe(
            Effect.catch((error) =>
              Effect.logDebug("j3.bot_make.workspace_move_skipped", {
                threadId: targetId,
                projectId,
                error,
              }),
            ),
          );
      }
      return { id: agent.id, name: agent.name };
    }).pipe(failing),
  ),
  bot_remove: McpToolAccess.actsAsCaller(({ threadId }) =>
    Effect.gen(function* () {
      const callerThreadId = yield* callerId;
      const targetId = threadId ? String(threadId) : callerThreadId;
      if (targetId !== callerThreadId) {
        yield* requirePermission("modifyOtherAgents", "remove another agent");
      }
      yield* (yield* RoomService).removeBot(targetId);
      return { ok: true as const };
    }).pipe(failing),
  ),
  distill_to_artifact: McpToolAccess.actsAsCaller(({ title, summary, kind, upToSeq, room }) =>
    Effect.gen(function* () {
      const { threadId, channelId } = yield* place(room);
      const result = yield* (yield* ArtifactService).distillChannel({
        channelId,
        title,
        summary,
        ...(kind === undefined ? {} : { kind }),
        ...(upToSeq === undefined ? {} : { upToSeq }),
        author: threadId,
      });
      return {
        artifact: summaryOf(result.artifact),
        collapsedCount: result.collapsedCount,
        refUri: result.refUri,
      };
    }).pipe(failing),
  ),
  inbox_ping_user: McpToolAccess.actsAsCaller(({ summary }) =>
    Effect.gen(function* () {
      const threadId = yield* callerId;
      const channel = yield* directChannelForThread(threadId);
      yield* (yield* InboxActivityService).pingUserInbox({
        channelId: channel.id,
        agentId: threadId,
        summary,
      });
      return { ok: true as const };
    }).pipe(failing),
  ),
  dm_check_buffer: McpToolAccess.actsAsCaller(({ clear }) =>
    Effect.gen(function* () {
      const threadId = yield* callerId;
      const rooms = yield* RoomService;
      const items = yield* rooms.listDmBuffer(threadId);
      if (clear === true) {
        for (const item of items) {
          yield* rooms.deleteDmBufferItem(threadId, item.id);
        }
      }
      return { items: [...items], count: items.length };
    }).pipe(failing),
  ),
  dm_send_silent: McpToolAccess.actsAsCaller(({ message }) =>
    Effect.gen(function* () {
      const threadId = yield* callerId;
      const channel = yield* directChannelForThread(threadId);
      yield* (yield* InboxActivityService).recordActivity({
        channelId: channel.id,
        actor: threadId,
        eventType: "silent_update",
        summary: message,
      });
      return { ok: true as const };
    }).pipe(failing),
  ),
  working_set_list: McpToolAccess.readsAsCaller(({ room, agent }) =>
    Effect.gen(function* () {
      const { channelId, agentId } = yield* workingSetTarget(room, agent);
      const items = yield* (yield* RefGraphService).listWorkingSet(channelId);
      yield* syncAgentWorkingSet(channelId, agentId);
      return { items };
    }).pipe(failing),
  ),
  working_set_pin: McpToolAccess.actsAsCaller(({ ref, folder, room, agent }) =>
    Effect.gen(function* () {
      const callerThreadId = yield* callerId;
      const { channelId, agentId } = yield* workingSetTarget(room, agent);
      if (agentId !== undefined && agentId !== callerThreadId) {
        yield* requirePermission("manageRoomsAndSharing", "pin to another agent's shelf");
      }
      yield* (yield* RefGraphService).pinToWorkingSet({
        channelId,
        refUri: ref,
        ...(folder === undefined ? {} : { folder }),
      });
      yield* syncAgentWorkingSet(channelId, agentId);
      return { ok: true as const };
    }).pipe(failing),
  ),
  working_set_unpin: McpToolAccess.actsAsCaller(({ ref, room, agent }) =>
    Effect.gen(function* () {
      const callerThreadId = yield* callerId;
      const { channelId, agentId } = yield* workingSetTarget(room, agent);
      if (agentId !== undefined && agentId !== callerThreadId) {
        yield* requirePermission("manageRoomsAndSharing", "unpin from another agent's shelf");
      }
      yield* (yield* RefGraphService).unpinFromWorkingSet(channelId, ref);
      yield* syncAgentWorkingSet(channelId, agentId);
      return { ok: true as const };
    }).pipe(failing),
  ),
  ref_backlinks: McpToolAccess.readsAsCaller(({ ref }) =>
    Effect.gen(function* () {
      const refs = yield* RefGraphService;
      const [backlinks, outgoing] = yield* Effect.all([
        refs.getBacklinks(ref),
        refs.getOutgoingLinks(ref),
      ]);
      return { backlinks, outgoing };
    }).pipe(failing),
  ),
  ui_verify: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const verify = yield* HeadlessVerifyService;
      let projectId = input.projectId;
      if (input.target === "plugin" && projectId === undefined) {
        const threadId = yield* callerId;
        const threads = yield* ThreadManagementService;
        const shell = yield* threads
          .getThreadShell(ThreadId.make(threadId))
          .pipe(Effect.orElseSucceed(() => null));
        projectId = shell === null ? null : String(shell.projectId);
      }
      return yield* verify.verify({
        ...input,
        ...(projectId === undefined ? {} : { projectId }),
      });
    }).pipe(failing),
  ),
  thread_move_project: McpToolAccess.actsAsCaller(({ threadId, projectId, scratch }) =>
    Effect.gen(function* () {
      if ((projectId === undefined) === (scratch !== true)) {
        return yield* invalid("Pass either `projectId` or `scratch: true` (not both).");
      }
      const ownThreadId = yield* callerId;
      const targetThreadId = threadId ?? ThreadId.make(ownThreadId);
      const workspace = yield* ThreadWorkspaceService;
      return yield* workspace.moveWorkspaceWhenIdle({
        threadId: targetThreadId,
        target: scratch === true ? { type: "scratch" } : { type: "project", projectId: projectId! },
        deferIfRunning: String(targetThreadId) === ownThreadId,
      });
    }).pipe(failing),
  ),
});
