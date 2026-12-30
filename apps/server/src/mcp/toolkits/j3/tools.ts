import {
  J3ArtifactKind,
  J3Channel,
  J3ArtifactRevision,
  J3BoardNodeKind,
  J3DmBufferMessage,
  J3EntityLink,
  J3Graph,
  J3GraphEdge,
  J3GraphKind,
  J3GraphNode,
  J3GraphRun,
  J3OptMemEntry,
  J3OptMemNode,
  J3QueueTask,
  J3QueueTaskStatus,
  J3WorkingSetItem,
  OrchestratorMcpFailure,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as AgentRegistryService from "../../../j3/AgentRegistryService.ts";
import * as ArtifactService from "../../../j3/ArtifactService.ts";
import * as ChannelOrchestratorService from "../../../j3/ChannelOrchestratorService.ts";
import * as GraphService from "../../../j3/GraphService.ts";
import * as HeadlessVerifyService from "../../../j3/HeadlessVerifyService.ts";
import * as InboxActivityService from "../../../j3/InboxActivityService.ts";
import * as OptMemService from "../../../j3/OptMemService.ts";
import * as QueueService from "../../../j3/QueueService.ts";
import * as RefGraphService from "../../../j3/RefGraphService.ts";
import * as RoomService from "../../../j3/RoomService.ts";
import * as SemanticBoardService from "../../../j3/SemanticBoardService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadWorkspaceService from "../../../project/ThreadWorkspaceService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ThreadWorkspaceService.ThreadWorkspaceService,
    AgentRegistryService.AgentRegistryService,
    ArtifactService.ArtifactService,
    ChannelOrchestratorService.ChannelOrchestratorService,
    GraphService.GraphService,
    HeadlessVerifyService.HeadlessVerifyService,
    InboxActivityService.InboxActivityService,
    OptMemService.OptMemService,
    QueueService.QueueService,
    RefGraphService.RefGraphService,
    RoomService.RoomService,
    SemanticBoardService.SemanticBoardService,
  ],
};

/** Everything here belongs to a thread or to a room one is in, so outside clients have no use for it. */
const reading = <T extends Tool.Any>(title: string, tool: T) =>
  tool
    .annotate(Tool.Title, title)
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients) as T;
const writing = <T extends Tool.Any>(title: string, tool: T, destructive = false) =>
  tool
    .annotate(Tool.Title, title)
    .annotate(Tool.Destructive, destructive)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients) as T;

const room = Schema.optionalKey(
  TrimmedNonEmptyString.annotate({ description: "A #room you are in. Default: this chat." }),
);
const Ok = Schema.Struct({ ok: Schema.Literal(true) });
const memoryScope = Schema.optionalKey(
  Schema.Literals(["local", "global"]).annotate({
    description:
      "Memory scope. Use `global` for the shared cross-agent memory tree (mem_global); default is this chat or room.",
  }),
);

const ArtifactSummary = Schema.Struct({
  ref: Schema.String,
  title: Schema.String,
  kind: J3ArtifactKind,
  version: Schema.Number,
  updatedAt: Schema.String,
});

const ArtifactRead = reading(
  "Read artifacts",
  Tool.make("artifact_read", {
    ...shared,
    description:
      "Read a document from the Artifacts panel by ref (art:slug), or list the chat's artifacts without one.",
    parameters: Schema.Struct({ ref: Schema.optionalKey(TrimmedNonEmptyString), room }),
    success: Schema.Struct({
      artifacts: Schema.Array(ArtifactSummary),
      content: Schema.NullOr(Schema.String),
    }),
  }),
);
const ArtifactCreate = writing(
  "Create an artifact",
  Tool.make("artifact_create", {
    ...shared,
    description:
      'Save a living document (spec, decision, design, notes) the user reads and edits beside the chat. Use `kind: "html"` for a live interactive HTML preview in the Artifacts pane. Use for text worth keeping, not for repository files.',
    parameters: Schema.Struct({
      title: TrimmedNonEmptyString,
      content: Schema.String,
      kind: Schema.optionalKey(J3ArtifactKind),
      room,
    }),
    success: ArtifactSummary,
  }),
);
const ArtifactPatch = writing(
  "Update an artifact",
  Tool.make("artifact_patch", {
    ...shared,
    description:
      "Replace an artifact's content. Read it first and pass the version you read; if someone changed it since, this fails: read again and merge.",
    parameters: Schema.Struct({
      ref: TrimmedNonEmptyString,
      expectedVersion: Schema.Number,
      content: Schema.String,
      title: Schema.optionalKey(TrimmedNonEmptyString),
    }),
    success: ArtifactSummary,
  }),
);
const ArtifactHistory = reading(
  "Read artifact history",
  Tool.make("artifact_history", {
    ...shared,
    description: "List saved revisions of an artifact by ref (art:slug).",
    parameters: Schema.Struct({ ref: TrimmedNonEmptyString }),
    success: Schema.Struct({ revisions: Schema.Array(J3ArtifactRevision) }),
  }),
);
const ArtifactExport = writing(
  "Export artifact to file",
  Tool.make("artifact_export", {
    ...shared,
    description:
      "Write a living artifact to a file on disk (`targetPath` optional if already synced).",
    parameters: Schema.Struct({
      ref: TrimmedNonEmptyString,
      targetPath: Schema.optionalKey(TrimmedNonEmptyString),
    }),
    success: Schema.Struct({
      artifact: ArtifactSummary,
      writtenPath: Schema.String,
    }),
  }),
);

const BoardView = Schema.Struct({
  nodes: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      kind: J3BoardNodeKind,
      group: Schema.NullOr(Schema.String),
      status: Schema.NullOr(Schema.String),
      ref: Schema.NullOr(Schema.String),
    }),
  ),
  edges: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      from: Schema.String,
      to: Schema.String,
      label: Schema.NullOr(Schema.String),
    }),
  ),
});
const BoardRead = reading(
  "Read the board",
  Tool.make("board_read", {
    ...shared,
    description: "Read the chat's idea board: its nodes, groups and connections.",
    parameters: Schema.Struct({ room }),
    success: BoardView,
  }),
);
const nodeFields = {
  kind: Schema.optionalKey(J3BoardNodeKind),
  group: Schema.optionalKey(TrimmedNonEmptyString),
  status: Schema.optionalKey(TrimmedNonEmptyString),
  ref: Schema.optionalKey(TrimmedNonEmptyString),
};
const BoardAction = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("pin"),
    nodeId: TrimmedNonEmptyString,
    x: Schema.NullOr(Schema.Number),
    y: Schema.NullOr(Schema.Number),
  }),
  Schema.Struct({
    action: Schema.Literal("disconnect"),
    edgeId: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    action: Schema.Literal("update_edge"),
    edgeId: TrimmedNonEmptyString,
    label: Schema.NullOr(Schema.String),
  }),
]);
const BoardEdit = writing(
  "Edit the board",
  Tool.make("board_edit", {
    ...shared,
    description:
      "Change the chat's idea board in one call. Describe nodes and connections; positions are laid out for you unless you pin nodes with `x`/`y` on `add` or the `pin` action. Use `update_edge` to set or clear an edge label and `disconnect` to remove an edge. `group`, `from` and `to` take a node id, or the `key` of a node added in this call; edge ids come from `board_read`.",
    parameters: Schema.Struct({
      add: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            key: Schema.optionalKey(TrimmedNonEmptyString),
            label: TrimmedNonEmptyString,
            x: Schema.optionalKey(Schema.Number),
            y: Schema.optionalKey(Schema.Number),
            ...nodeFields,
          }),
        ),
      ),
      update: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            id: TrimmedNonEmptyString,
            label: Schema.optionalKey(TrimmedNonEmptyString),
            ...nodeFields,
          }),
        ),
      ),
      connect: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            from: TrimmedNonEmptyString,
            to: TrimmedNonEmptyString,
            label: Schema.optionalKey(TrimmedNonEmptyString),
          }),
        ),
      ),
      actions: Schema.optionalKey(Schema.Array(BoardAction)),
      remove: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
      room,
    }),
    success: BoardView,
  }),
  true,
);

const GraphList = reading(
  "List graphs and routines",
  Tool.make("graph_list", {
    ...shared,
    description:
      "List programmatic graphs and routines stored on this server, newest first. Optionally filter by `agentId` or `projectId`.",
    parameters: Schema.Struct({
      agentId: Schema.optionalKey(TrimmedNonEmptyString),
      projectId: Schema.optionalKey(TrimmedNonEmptyString),
    }),
    success: Schema.Struct({ graphs: Schema.Array(J3Graph) }),
  }),
);
const GraphCreate = writing(
  "Create or update a graph",
  Tool.make("graph_create", {
    ...shared,
    description:
      "Create a programmatic graph or routine from `name`, `nodes` and `edges`, or update an existing one by passing its `id` with the fields to change. Nodes have `id`, `kind`, `label`, `config`; edges have `id`, `from`, `to`. Node kinds include `trigger`, `inbox_notify`, `condition`, `mcp_tool`, `browser`, `shell`, `agent` (with `outputSchema`), and `human_approval`. Routines default to the calling agent as owner; targeting other agents requires `modifyOtherAgents` permission.",
    parameters: Schema.Struct({
      id: Schema.optionalKey(TrimmedNonEmptyString),
      name: Schema.optionalKey(TrimmedNonEmptyString),
      description: Schema.optionalKey(Schema.String),
      enabled: Schema.optionalKey(Schema.Boolean),
      kind: Schema.optionalKey(J3GraphKind),
      agentId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
      projectId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
      nodes: Schema.optionalKey(Schema.Array(J3GraphNode)),
      edges: Schema.optionalKey(Schema.Array(J3GraphEdge)),
    }),
    success: J3Graph,
  }),
);
const GraphRun = writing(
  "Run a graph or routine",
  Tool.make("graph_run", {
    ...shared,
    description:
      "Run a saved graph or routine by id with optional `triggerKind` and `input` context. Returns the run with per-node states and outputs.",
    parameters: Schema.Struct({
      graphId: TrimmedNonEmptyString,
      triggerKind: Schema.optionalKey(TrimmedNonEmptyString),
      input: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    }),
    success: J3GraphRun,
  }),
  true,
);
const GraphDelete = writing(
  "Delete a graph",
  Tool.make("graph_delete", {
    ...shared,
    description: "Delete a saved graph or routine by id, including its run history.",
    parameters: Schema.Struct({ id: TrimmedNonEmptyString }),
    success: Ok,
  }),
  true,
);
const GraphRuns = reading(
  "Read graph runs",
  Tool.make("graph_runs", {
    ...shared,
    description:
      "List recent runs of a graph by `graphId`, or read one run by `runId` with its per-node states and outputs.",
    parameters: Schema.Struct({
      graphId: Schema.optionalKey(TrimmedNonEmptyString),
      runId: Schema.optionalKey(TrimmedNonEmptyString),
      limit: Schema.optionalKey(Schema.Number),
    }),
    success: Schema.Struct({
      run: Schema.optional(J3GraphRun),
      runs: Schema.optional(Schema.Array(J3GraphRun)),
    }),
  }),
);
const GraphResolveApproval = writing(
  "Resolve graph approval",
  Tool.make("graph_resolve_approval", {
    ...shared,
    description:
      "Approve or reject a `human_approval` node waiting in a graph run. Approving resumes the run; rejecting fails it.",
    parameters: Schema.Struct({
      runId: TrimmedNonEmptyString,
      nodeId: TrimmedNonEmptyString,
      decision: Schema.Literals(["approve", "reject"]),
    }),
    success: Schema.Struct({ run: J3GraphRun }),
  }),
);

const QueueList = reading(
  "List queue tasks",
  Tool.make("queue_list", {
    ...shared,
    description: "List the shared task queue of this chat or a room, highest priority first.",
    parameters: Schema.Struct({ status: Schema.optionalKey(J3QueueTaskStatus), room }),
    success: Schema.Struct({ tasks: Schema.Array(J3QueueTask) }),
  }),
);
const QueueAdd = writing(
  "Add a queue task",
  Tool.make("queue_add", {
    ...shared,
    description:
      "Add a task to the shared queue the user and other bots see and can claim. Not for your own step-by-step plan.",
    parameters: Schema.Struct({
      title: TrimmedNonEmptyString,
      details: Schema.optionalKey(TrimmedNonEmptyString),
      priority: Schema.optionalKey(Schema.Number),
      ref: Schema.optionalKey(TrimmedNonEmptyString),
      room,
    }),
    success: J3QueueTask,
  }),
);
const QueueClaim = writing(
  "Claim a queue task",
  Tool.make("queue_claim", {
    ...shared,
    description: "Take a queue task before working on it. Fails if another agent holds it.",
    parameters: Schema.Struct({ id: Schema.Number }),
    success: J3QueueTask,
  }),
);
const QueueUpdate = writing(
  "Update a queue task",
  Tool.make("queue_update", {
    ...shared,
    description: "Mark a queue task done or blocked, or correct its text.",
    parameters: Schema.Struct({
      id: Schema.Number,
      status: Schema.optionalKey(J3QueueTaskStatus),
      title: Schema.optionalKey(TrimmedNonEmptyString),
      details: Schema.optionalKey(TrimmedNonEmptyString),
    }),
    success: J3QueueTask,
  }),
);

const MemoWake = reading(
  "Load memory",
  Tool.make("memo_wake", {
    ...shared,
    description:
      "Load the chat's long-term memory: summaries, recent notes, and spans that still need a summary.",
    parameters: Schema.Struct({ room, scope: memoryScope }),
    success: Schema.Struct({
      context: Schema.String,
      totalNotes: Schema.Number,
      needSummary: Schema.Array(Schema.Struct({ lo: Schema.Number, hi: Schema.Number })),
    }),
  }),
);
const MemoNote = writing(
  "Remember a note",
  Tool.make("memo_note", {
    ...shared,
    description:
      "Remember one durable fact, decision or preference for later turns. One fact per note.",
    parameters: Schema.Struct({ content: TrimmedNonEmptyString, room, scope: memoryScope }),
    success: J3OptMemEntry,
  }),
);
const MemoRecall = reading(
  "Search memory",
  Tool.make("memo_recall", {
    ...shared,
    description: "Search the chat's long-term memory by words, or by pattern with mode regex.",
    parameters: Schema.Struct({
      query: TrimmedNonEmptyString,
      mode: Schema.optionalKey(Schema.Literals(["fts", "regex"])),
      room,
      scope: memoryScope,
    }),
    success: Schema.Struct({ notes: Schema.Array(J3OptMemEntry) }),
  }),
);
const span = { lo: Schema.Number, hi: Schema.Number };
const MemoZoom = reading(
  "Open a memory span",
  Tool.make("memo_zoom", {
    ...shared,
    description: "Read the original notes behind a memory summary, by its lo and hi.",
    parameters: Schema.Struct({ ...span, room, scope: memoryScope }),
    success: Schema.Struct({ notes: Schema.Array(J3OptMemEntry) }),
  }),
);
const MemoNap = writing(
  "Summarize memory",
  Tool.make("memo_nap", {
    ...shared,
    description:
      "Store your summary for a span that memo_wake lists in needSummary, or call with no arguments to auto-summarize all pending spans.",
    parameters: Schema.Struct({
      lo: Schema.optionalKey(Schema.Number),
      hi: Schema.optionalKey(Schema.Number),
      summary: Schema.optionalKey(TrimmedNonEmptyString),
      room,
      scope: memoryScope,
    }),
    success: Schema.Struct({ nodes: Schema.Array(J3OptMemNode) }),
  }),
);
const MemoForget = writing(
  "Forget memory",
  Tool.make("memo_forget", {
    ...shared,
    description: "Delete a span of remembered notes, only when they are wrong or the user asks.",
    parameters: Schema.Struct({ ...span, room, scope: memoryScope }),
    success: Schema.Struct({ forgotten: Schema.Number }),
  }),
  true,
);

const ChannelRead = reading(
  "Read a room",
  Tool.make("channel_read", {
    ...shared,
    description:
      "Read a group room's recent messages, or list the rooms you are in without `room`.",
    parameters: Schema.Struct({ room: Schema.optionalKey(TrimmedNonEmptyString) }),
    success: Schema.Struct({
      rooms: Schema.Array(Schema.String),
      messages: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          seq: Schema.Number,
          from: Schema.String,
          body: Schema.String,
          at: Schema.String,
        }),
      ),
    }),
  }),
);
const ChannelPost = writing(
  "Post in a room",
  Tool.make("channel_post", {
    ...shared,
    description:
      "Post in a group room you are in. Plain text informs everyone, @bot wakes that bot, @bot! asks it in private. Do not use it to answer a [room] message: your final answer is posted there already.",
    parameters: Schema.Struct({ room: TrimmedNonEmptyString, body: TrimmedNonEmptyString }),
    success: Schema.Struct({ woke: Schema.Number }),
  }),
);
const ChannelCheckUnread = reading(
  "Check unread room messages",
  Tool.make("channel_check_unread", {
    ...shared,
    description:
      "Pull unseen messages in a #room since your read cursor (never echoes your own messages). Advances your read cursor by default unless `ack: false`.",
    parameters: Schema.Struct({
      room: TrimmedNonEmptyString,
      ack: Schema.optionalKey(Schema.Boolean),
    }),
    success: Schema.Struct({
      latestSeq: Schema.Number,
      messages: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          seq: Schema.Number,
          from: Schema.String,
          tag: Schema.String,
          body: Schema.String,
          at: Schema.String,
        }),
      ),
    }),
  }),
);
const ScheduleCheckInbox = writing(
  "Schedule conditional inbox check",
  Tool.make("schedule_check_inbox", {
    ...shared,
    description:
      "Schedule a delayed check on a #room (5s to 24h). Zero tokens if nothing new arrived; wakes you only if unread messages exist when the timer fires.",
    parameters: Schema.Struct({
      room: TrimmedNonEmptyString,
      afterSeconds: Schema.Number,
      reason: Schema.optionalKey(TrimmedNonEmptyString),
    }),
    success: Schema.Struct({ dueAt: Schema.String }),
  }),
);
const ChannelBroadcastWhisper = writing(
  "Broadcast a whispered message",
  Tool.make("channel_broadcast_whisper", {
    ...shared,
    description:
      "Make a previously whispered room message visible to everyone in the room so other bots see it on their next delta.",
    parameters: Schema.Struct({ messageId: TrimmedNonEmptyString }),
    success: Ok,
  }),
);
const ChannelCreate = writing(
  "Create a group room",
  Tool.make("channel_create", {
    ...shared,
    description:
      "Create a new #room (group channel) with you, the user, and any listed bot thread IDs or @handles as members. Use this whenever you need to collaborate with another bot.",
    parameters: Schema.Struct({
      title: TrimmedNonEmptyString,
      bots: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
      projectId: Schema.optionalKey(ProjectId),
    }),
    success: Schema.Struct({
      channelId: Schema.String,
      title: Schema.String,
      memberIds: Schema.Array(Schema.String),
    }),
  }),
);
const ChannelSpawnSubchat = writing(
  "Spawn a subagent room",
  Tool.make("channel_spawn_subchat", {
    ...shared,
    description:
      "Spawn a collapsible subagent room beneath this thread. `bots` names agents by @handle or thread ID; omitting it uses this agent. `includeCreator` also adds you as a member when `bots` are listed. `initialPrompt` is posted to the new room.",
    parameters: Schema.Struct({
      title: TrimmedNonEmptyString,
      bots: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
      initialPrompt: Schema.optionalKey(TrimmedNonEmptyString),
      includeCreator: Schema.optionalKey(Schema.Boolean),
    }),
    success: Schema.Struct({
      channel: J3Channel,
      memberIds: Schema.Array(Schema.String),
    }),
  }),
);
const ChannelAddMember = writing(
  "Add a bot to a room",
  Tool.make("channel_add_member", {
    ...shared,
    description: "Add a registered bot (by thread ID or @handle) to a #room you are in.",
    parameters: Schema.Struct({
      room: TrimmedNonEmptyString,
      bot: TrimmedNonEmptyString,
    }),
    success: Ok,
  }),
);
const ChannelJoin = writing(
  "Join a group room",
  Tool.make("channel_join", {
    ...shared,
    description:
      "Join an existing #room by room ID or #title. Auto-registers this thread as a room-capable agent and asks the user for permission when required.",
    parameters: Schema.Struct({
      room: TrimmedNonEmptyString,
    }),
    success: Schema.Struct({
      channelId: Schema.String,
      title: Schema.String,
    }),
  }),
);
const ChannelDelete = writing(
  "Delete a room",
  Tool.make("channel_delete", {
    ...shared,
    description:
      "Delete a #room you are in, with its messages and shelf. Accepts a room id or #title.",
    parameters: Schema.Struct({ room: TrimmedNonEmptyString }),
    success: Ok,
  }),
  true,
);
const ChannelArchive = writing(
  "Archive or unarchive a room",
  Tool.make("channel_archive", {
    ...shared,
    description:
      "Archive (or unarchive with `archived: false`) a subagent, group, or 1:1 agent_dm room when done. Pass `autoArchiveHours` (0 or null to disable) to adjust a 1:1's auto-archive timer without archiving.",
    parameters: Schema.Struct({
      channelId: TrimmedNonEmptyString,
      archived: Schema.optionalKey(Schema.Boolean),
      autoArchiveHours: Schema.optionalKey(Schema.NullOr(Schema.Number)),
    }),
    success: Schema.Struct({
      channelId: Schema.String,
      title: Schema.String,
      archived: Schema.Boolean,
      archiveRequested: Schema.optional(Schema.Boolean),
      archivedAt: Schema.NullOr(Schema.String),
      autoArchiveAfterHours: Schema.optional(Schema.NullOr(Schema.Number)),
    }),
  }),
);
const AgentDm = writing(
  "Message another agent 1:1",
  Tool.make("agent_dm", {
    ...shared,
    description:
      "Open or reuse a 1:1 DM channel with another agent and post a message waking it. Auto-archives after 24h inactive by default.",
    parameters: Schema.Struct({
      targetAgent: TrimmedNonEmptyString,
      message: TrimmedNonEmptyString,
      autoArchiveHours: Schema.optionalKey(Schema.NullOr(Schema.Number)),
    }),
    success: Schema.Struct({
      channelId: Schema.String,
      title: Schema.String,
      reused: Schema.Boolean,
      autoArchiveAfterHours: Schema.NullOr(Schema.Number),
      messageId: Schema.String,
    }),
  }),
);
const ChannelMoveProject = writing(
  "Move room to project",
  Tool.make("channel_move_project", {
    ...shared,
    description:
      "Assign a #room you are in to a local project (`projectId` from `t3_project_list`), or unassign it with `projectId: null`. Accepts a room id or #title.",
    parameters: Schema.Struct({
      room: TrimmedNonEmptyString,
      projectId: Schema.NullOr(ProjectId),
    }),
    success: Schema.Struct({
      ok: Schema.Literal(true),
      channelId: Schema.String,
      projectId: Schema.NullOr(ProjectId),
    }),
  }),
  true,
);
const BotMake = writing(
  "Register a persistent bot",
  Tool.make("bot_make", {
    ...shared,
    description:
      "Register a thread as a persistent bot so it can join #rooms and be pinged by @handle. Omit `threadId` for this thread. Optional `name` sets its @handle and thread title; `systemPrompt` sets its instructions; `projectId` places the bot in that project (`null` keeps it a global bot without creating a scratch folder).",
    parameters: Schema.Struct({
      threadId: Schema.optionalKey(ThreadId),
      name: Schema.optionalKey(TrimmedNonEmptyString),
      systemPrompt: Schema.optionalKey(Schema.String),
      projectId: Schema.optionalKey(Schema.NullOr(ProjectId)),
    }),
    success: Schema.Struct({ id: Schema.String, name: Schema.String }),
  }),
);
const BotRemove = writing(
  "Unregister a persistent bot",
  Tool.make("bot_remove", {
    ...shared,
    description:
      "Remove persistent bot registration from a thread. Omit `threadId` for this thread.",
    parameters: Schema.Struct({ threadId: Schema.optionalKey(ThreadId) }),
    success: Ok,
  }),
  true,
);
const DistillToArtifact = writing(
  "Distill discussion to artifact",
  Tool.make("distill_to_artifact", {
    ...shared,
    description:
      "Compress a room or chat discussion into a living artifact and collapse the old messages behind its ref.",
    parameters: Schema.Struct({
      title: TrimmedNonEmptyString,
      summary: Schema.String,
      kind: Schema.optionalKey(J3ArtifactKind),
      upToSeq: Schema.optionalKey(Schema.Number),
      room,
    }),
    success: Schema.Struct({
      artifact: ArtifactSummary,
      collapsedCount: Schema.Number,
      refUri: Schema.String,
    }),
  }),
);
const InboxPing = writing(
  "Ask for the user's attention",
  Tool.make("inbox_ping_user", {
    ...shared,
    description:
      "Put one line in the user's inbox when work cannot go on without them or a result needs them now. Not for progress.",
    parameters: Schema.Struct({ summary: TrimmedNonEmptyString }),
    success: Ok,
  }),
);
const DmCheckBuffer = writing(
  "Check buffered DM notes",
  Tool.make("dm_check_buffer", {
    ...shared,
    description:
      "Read messages the user buffered while you worked. Set clear: true to consume and delete them.",
    parameters: Schema.Struct({ clear: Schema.optionalKey(Schema.Boolean) }),
    success: Schema.Struct({ items: Schema.Array(J3DmBufferMessage), count: Schema.Number }),
  }),
  true,
);
const DmSendSilent = writing(
  "Send silent progress update",
  Tool.make("dm_send_silent", {
    ...shared,
    description:
      "Log a minor mid-turn progress update without notifying the user or creating an inbox item.",
    parameters: Schema.Struct({ message: TrimmedNonEmptyString }),
    success: Ok,
  }),
);
const WorkingSetAgent = Schema.optionalKey(
  TrimmedNonEmptyString.annotate({
    description: "Another registered agent (@handle or thread ID). Cannot be used with `room`.",
  }),
);
const WorkingSetList = reading(
  "List shelf items",
  Tool.make("working_set_list", {
    ...shared,
    description: "List the pinned refs on this chat's, a room's, or another agent's parked shelf.",
    parameters: Schema.Struct({ room, agent: WorkingSetAgent }),
    success: Schema.Struct({ items: Schema.Array(J3WorkingSetItem) }),
  }),
);
const WorkingSetPin = writing(
  "Pin to the shelf",
  Tool.make("working_set_pin", {
    ...shared,
    description:
      "Pin a ref (art:slug, task:14) to this chat's, a room's, or another agent's parked shelf so the user or agent can reopen it. New artifacts are pinned already.",
    parameters: Schema.Struct({
      ref: TrimmedNonEmptyString,
      folder: Schema.optionalKey(TrimmedNonEmptyString),
      room,
      agent: WorkingSetAgent,
    }),
    success: Ok,
  }),
);
const WorkingSetUnpin = writing(
  "Unpin from the shelf",
  Tool.make("working_set_unpin", {
    ...shared,
    description: "Remove a ref from this chat's, a room's, or another agent's parked shelf.",
    parameters: Schema.Struct({ ref: TrimmedNonEmptyString, room, agent: WorkingSetAgent }),
    success: Ok,
  }),
);
const RefBacklinks = reading(
  "Read ref links",
  Tool.make("ref_backlinks", {
    ...shared,
    description:
      "List incoming backlinks and outgoing links for a universal ref (art:slug, task:14, board:...).",
    parameters: Schema.Struct({ ref: TrimmedNonEmptyString }),
    success: Schema.Struct({
      backlinks: Schema.Array(J3EntityLink),
      outgoing: Schema.Array(J3EntityLink),
    }),
  }),
);
const ThreadMoveProject = writing(
  "Move thread to local project",
  Tool.make("thread_move_project", {
    ...shared,
    description:
      "Move a thread to a local project (`projectId` from `t3_project_list`) or to No project (`scratch: true`) on this machine. Omit `threadId` for this thread (moving this thread applies as soon as your turn ends). Never use `t3_thread_handoff` for local projects; `t3_thread_handoff` is only for moving to another machine.",
    parameters: Schema.Struct({
      threadId: Schema.optionalKey(ThreadId),
      projectId: Schema.optionalKey(ProjectId),
      scratch: Schema.optionalKey(Schema.Boolean),
    }),
    success: Schema.Struct({
      projectId: ProjectId,
      cwd: Schema.String,
      movesWhenTurnEnds: Schema.Boolean,
    }),
  }),
  true,
);

const UiVerifyAction = Schema.Struct({
  click: Schema.optionalKey(TrimmedNonEmptyString),
  fill: Schema.optionalKey(
    Schema.Struct({
      selector: TrimmedNonEmptyString,
      value: Schema.String,
    }),
  ),
  waitMs: Schema.optionalKey(Schema.Number),
});
const UiVerify = reading(
  "Verify UI headlessly",
  Tool.make("ui_verify", {
    ...shared,
    description:
      "Render a J3 plugin, HTML artifact, or local loopback URL in a headless browser (never opens a desktop window). Returns console/page errors, overflow px, text preview, and a screenshotPath you can inspect with read_file.",
    parameters: Schema.Struct({
      target: Schema.Literals(["plugin", "artifact", "url"]),
      idOrUrl: TrimmedNonEmptyString,
      projectId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
      width: Schema.optionalKey(Schema.Number),
      height: Schema.optionalKey(Schema.Number),
      theme: Schema.optionalKey(Schema.Literals(["dark", "light"])),
      waitMs: Schema.optionalKey(Schema.Number),
      actions: Schema.optionalKey(Schema.Array(UiVerifyAction)),
    }),
    success: Schema.Struct({
      ok: Schema.Boolean,
      screenshotPath: Schema.String,
      viewport: Schema.Struct({ width: Schema.Number, height: Schema.Number }),
      consoleErrors: Schema.Array(Schema.String),
      consoleWarnings: Schema.Array(Schema.String),
      pageErrors: Schema.Array(Schema.String),
      horizontalOverflowPx: Schema.Number,
      textPreview: Schema.String,
      emittedMessages: Schema.Array(Schema.String),
      openedRefs: Schema.Array(Schema.String),
      durationMs: Schema.Number,
    }),
  }),
);

export const J3Toolkit = Toolkit.make(
  ArtifactRead,
  ArtifactCreate,
  ArtifactPatch,
  ArtifactHistory,
  ArtifactExport,
  BoardRead,
  BoardEdit,
  GraphList,
  GraphCreate,
  GraphRun,
  GraphDelete,
  GraphRuns,
  GraphResolveApproval,
  QueueList,
  QueueAdd,
  QueueClaim,
  QueueUpdate,
  MemoWake,
  MemoNote,
  MemoRecall,
  MemoZoom,
  MemoNap,
  MemoForget,
  ChannelRead,
  ChannelCheckUnread,
  ScheduleCheckInbox,
  ChannelPost,
  ChannelBroadcastWhisper,
  ChannelCreate,
  ChannelSpawnSubchat,
  ChannelAddMember,
  ChannelJoin,
  ChannelDelete,
  ChannelArchive,
  AgentDm,
  ChannelMoveProject,
  BotMake,
  BotRemove,
  DistillToArtifact,
  InboxPing,
  DmCheckBuffer,
  DmSendSilent,
  WorkingSetList,
  WorkingSetPin,
  WorkingSetUnpin,
  RefBacklinks,
  ThreadMoveProject,
  UiVerify,
);
