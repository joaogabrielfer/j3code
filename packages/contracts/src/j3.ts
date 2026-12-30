import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";

export const J3_CLIENT_CAPABILITY = "j3" as const;

export const J3ChannelKind = Schema.Literals([
  "direct",
  "group",
  "subagent",
  "scratch",
  "agent_dm",
]);
export type J3ChannelKind = typeof J3ChannelKind.Type;

export const J3DeliveryMode = Schema.Literals(["ambient", "ping", "whisper"]);
export type J3DeliveryMode = typeof J3DeliveryMode.Type;

export const J3AmbientMode = Schema.Literals(["passive", "active"]);
export type J3AmbientMode = typeof J3AmbientMode.Type;

export const J3InboxStatus = Schema.Literals(["unread", "read", "resolved"]);
export type J3InboxStatus = typeof J3InboxStatus.Type;

export const J3QueuedMessageStatus = Schema.Literals([
  "waiting",
  "paused_drift",
  "sent",
  "cancelled",
]);
export type J3QueuedMessageStatus = typeof J3QueuedMessageStatus.Type;

export const J3ScratchChannel = Schema.Struct({
  id: Schema.String,
  kind: J3ChannelKind,
  title: Schema.String,
  projectId: Schema.NullOr(Schema.String),
  t3ThreadId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type J3ScratchChannel = typeof J3ScratchChannel.Type;

export const J3ScratchMessage = Schema.Struct({
  id: Schema.String,
  seq: Schema.Number,
  channelId: Schema.String,
  senderKind: Schema.Literals(["user", "agent", "system"]),
  senderId: Schema.String,
  body: Schema.String,
  deliveryMode: J3DeliveryMode,
  createdAt: Schema.String,
});
export type J3ScratchMessage = typeof J3ScratchMessage.Type;

export const J3CreateScratchInput = Schema.Struct({
  title: Schema.optionalKey(TrimmedNonEmptyString),
});
export type J3CreateScratchInput = typeof J3CreateScratchInput.Type;

export const J3PostScratchMessageInput = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  body: TrimmedNonEmptyString,
  senderKind: Schema.optionalKey(Schema.Literals(["user", "agent", "system"])),
  senderId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type J3PostScratchMessageInput = typeof J3PostScratchMessageInput.Type;

export const J3PromoteScratchInput = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  /** Target project directory name (joined under defaultProjectsDirectory when relative) or absolute path. */
  projectPath: Schema.optionalKey(TrimmedString),
  projectId: Schema.optionalKey(TrimmedNonEmptyString),
  t3ThreadId: Schema.optionalKey(TrimmedNonEmptyString),
  title: Schema.optionalKey(TrimmedNonEmptyString),
});
export type J3PromoteScratchInput = typeof J3PromoteScratchInput.Type;

export const J3PromoteScratchResult = Schema.Struct({
  channel: J3ScratchChannel,
  resolvedProjectPath: Schema.NullOr(Schema.String),
});
export type J3PromoteScratchResult = typeof J3PromoteScratchResult.Type;

export const J3QueuedMessage = Schema.Struct({
  id: Schema.String,
  channelId: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  providerInstanceId: Schema.String,
  payloadJson: Schema.String,
  gitHeadSha: Schema.NullOr(Schema.String),
  workspaceCwd: Schema.NullOr(Schema.String),
  sendAfter: Schema.NullOr(Schema.String),
  retryCount: Schema.Number,
  lastError: Schema.NullOr(Schema.String),
  status: J3QueuedMessageStatus,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type J3QueuedMessage = typeof J3QueuedMessage.Type;

export const J3EnqueueUsageResetInput = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  threadId: Schema.optionalKey(TrimmedNonEmptyString),
  providerInstanceId: TrimmedNonEmptyString,
  payloadJson: Schema.String,
  workspaceCwd: Schema.optionalKey(TrimmedString),
  /** Raw provider reset timestamp (ISO); server applies a safety jitter buffer. */
  resetAt: Schema.optionalKey(Schema.String),
});
export type J3EnqueueUsageResetInput = typeof J3EnqueueUsageResetInput.Type;

export const J3UpdateQueuedMessageInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  payloadJson: Schema.optionalKey(Schema.String),
  sendAfter: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: Schema.optionalKey(J3QueuedMessageStatus),
});
export type J3UpdateQueuedMessageInput = typeof J3UpdateQueuedMessageInput.Type;

export const J3AgentKind = Schema.Literals(["bot", "daemon"]);
export type J3AgentKind = typeof J3AgentKind.Type;

export const J3Agent = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: Schema.optionalKey(J3AgentKind),
  triggerSpec: Schema.optionalKey(Schema.NullOr(Schema.String)),
  previousName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  systemPrompt: Schema.String,
  providerInstanceId: Schema.NullOr(Schema.String),
  modelId: Schema.NullOr(Schema.String),
  memoryTreeId: Schema.String,
  turnBudgetPerHour: Schema.Number,
  capabilities: Schema.Array(Schema.String),
  createdAt: Schema.String,
});
export type J3Agent = typeof J3Agent.Type;

export const J3CreateAgentInput = Schema.Struct({
  name: TrimmedNonEmptyString,
  kind: Schema.optionalKey(J3AgentKind),
  triggerSpec: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  systemPrompt: Schema.String,
  providerInstanceId: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  modelId: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  turnBudgetPerHour: Schema.optionalKey(Schema.Number),
  capabilities: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type J3CreateAgentInput = typeof J3CreateAgentInput.Type;

export const J3UpdateAgentInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: Schema.optionalKey(TrimmedNonEmptyString),
  kind: Schema.optionalKey(J3AgentKind),
  triggerSpec: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  systemPrompt: Schema.optionalKey(Schema.String),
  providerInstanceId: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  modelId: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  turnBudgetPerHour: Schema.optionalKey(Schema.Number),
  capabilities: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type J3UpdateAgentInput = typeof J3UpdateAgentInput.Type;

export const J3Channel = Schema.Struct({
  id: Schema.String,
  kind: J3ChannelKind,
  parentChannelId: Schema.NullOr(Schema.String),
  t3ThreadId: Schema.NullOr(Schema.String),
  projectId: Schema.NullOr(Schema.String),
  title: Schema.String,
  previousName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  delegationPolicyJson: Schema.optionalKey(Schema.NullOr(Schema.String)),
  pingByDefault: Schema.Boolean,
  userJoined: Schema.Boolean,
  defaultAgentId: Schema.NullOr(Schema.String),
  maxAgentHops: Schema.Number,
  memoryTreeId: Schema.NullOr(Schema.String),
  archivedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  creatorAgentId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  autoArchiveAfterHours: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type J3Channel = typeof J3Channel.Type;

export const J3ChannelMember = Schema.Struct({
  channelId: Schema.String,
  memberKind: Schema.Literals(["user", "agent"]),
  memberId: Schema.String,
  ambientMode: J3AmbientMode,
  lastSeenMessageId: Schema.NullOr(Schema.String),
});
export type J3ChannelMember = typeof J3ChannelMember.Type;

export const J3CreateChannelInput = Schema.Struct({
  kind: J3ChannelKind,
  title: TrimmedNonEmptyString,
  parentChannelId: Schema.optionalKey(TrimmedNonEmptyString),
  projectId: Schema.optionalKey(TrimmedNonEmptyString),
  t3ThreadId: Schema.optionalKey(TrimmedNonEmptyString),
  pingByDefault: Schema.optionalKey(Schema.Boolean),
  userJoined: Schema.optionalKey(Schema.Boolean),
  defaultAgentId: Schema.optionalKey(TrimmedNonEmptyString),
  maxAgentHops: Schema.optionalKey(Schema.Number),
  agentIds: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
});
export type J3CreateChannelInput = typeof J3CreateChannelInput.Type;

export const J3AddChannelMemberInput = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  memberKind: Schema.Literals(["user", "agent"]),
  memberId: TrimmedNonEmptyString,
  ambientMode: Schema.optionalKey(J3AmbientMode),
});
export type J3AddChannelMemberInput = typeof J3AddChannelMemberInput.Type;

export const J3ChannelMessage = Schema.Struct({
  id: Schema.String,
  seq: Schema.Number,
  channelId: Schema.String,
  senderKind: Schema.Literals(["user", "agent", "system"]),
  senderId: Schema.String,
  body: Schema.String,
  deliveryMode: J3DeliveryMode,
  targetAgentIds: Schema.Array(Schema.String),
  visibleTo: Schema.NullOr(Schema.Array(Schema.String)),
  broadcastedAt: Schema.NullOr(Schema.String),
  hopCount: Schema.Number,
  collapsedIntoRef: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
export type J3ChannelMessage = typeof J3ChannelMessage.Type;

export const J3PostChannelMessageInput = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  body: TrimmedNonEmptyString,
  senderKind: Schema.optionalKey(Schema.Literals(["user", "agent", "system"])),
  senderId: Schema.optionalKey(TrimmedNonEmptyString),
  /** Optional explicit delivery override; when omitted, inferred from @agent / @agent! mentions and channel pingByDefault. */
  deliveryMode: Schema.optionalKey(J3DeliveryMode),
  targetAgentIds: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  hopCount: Schema.optionalKey(Schema.Number),
});
export type J3PostChannelMessageInput = typeof J3PostChannelMessageInput.Type;

export const J3PostChannelMessageResult = Schema.Struct({
  message: J3ChannelMessage,
  wakeAgentIds: Schema.Array(Schema.String),
  escalatedToInbox: Schema.Boolean,
});
export type J3PostChannelMessageResult = typeof J3PostChannelMessageResult.Type;

export const J3SpawnSubchatInput = Schema.Struct({
  parentChannelId: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  agentIds: Schema.Array(TrimmedNonEmptyString),
  initialPrompt: Schema.optionalKey(TrimmedNonEmptyString),
  creatorAgentId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type J3SpawnSubchatInput = typeof J3SpawnSubchatInput.Type;

export const J3AgentDeltaEntry = Schema.Struct({
  messageId: Schema.String,
  seq: Schema.Number,
  senderId: Schema.String,
  tag: Schema.Literals(["ambient", "ping", "whisper", "shared_whisper"]),
  body: Schema.String,
  createdAt: Schema.String,
});
export type J3AgentDeltaEntry = typeof J3AgentDeltaEntry.Type;

export const J3AgentDeltaDigest = Schema.Struct({
  channelId: Schema.String,
  agentId: Schema.String,
  entries: Schema.Array(J3AgentDeltaEntry),
  latestSeq: Schema.Number,
  formattedPromptPrefix: Schema.String,
});
export type J3AgentDeltaDigest = typeof J3AgentDeltaDigest.Type;

export const J3InboxItem = Schema.Struct({
  id: Schema.String,
  channelId: Schema.String,
  messageId: Schema.NullOr(Schema.String),
  agentId: Schema.String,
  summary: Schema.String,
  status: J3InboxStatus,
  createdAt: Schema.String,
});
export type J3InboxItem = typeof J3InboxItem.Type;

export const J3CreateInboxItemInput = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  messageId: Schema.optionalKey(TrimmedNonEmptyString),
  agentId: TrimmedNonEmptyString,
  summary: TrimmedNonEmptyString,
});
export type J3CreateInboxItemInput = typeof J3CreateInboxItemInput.Type;

export const J3ActivityEvent = Schema.Struct({
  id: Schema.String,
  channelId: Schema.NullOr(Schema.String),
  actor: Schema.String,
  eventType: Schema.String,
  summary: Schema.String,
  refUri: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
export type J3ActivityEvent = typeof J3ActivityEvent.Type;

export const J3RecordActivityInput = Schema.Struct({
  channelId: Schema.optionalKey(TrimmedNonEmptyString),
  actor: TrimmedNonEmptyString,
  eventType: TrimmedNonEmptyString,
  summary: TrimmedNonEmptyString,
  refUri: Schema.optionalKey(TrimmedNonEmptyString),
});
export type J3RecordActivityInput = typeof J3RecordActivityInput.Type;

export const J3MobileInboundInput = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  body: TrimmedNonEmptyString,
});
export type J3MobileInboundInput = typeof J3MobileInboundInput.Type;

export const J3MobileInboxReplyInput = Schema.Struct({
  inboxItemId: Schema.optionalKey(TrimmedNonEmptyString),
  body: TrimmedNonEmptyString,
});
export type J3MobileInboxReplyInput = typeof J3MobileInboxReplyInput.Type;

export const J3OptMemEntry = Schema.Struct({
  id: Schema.Number,
  treeId: Schema.String,
  idx: Schema.Number,
  author: Schema.String,
  content: Schema.String,
  createdAt: Schema.String,
});
export type J3OptMemEntry = typeof J3OptMemEntry.Type;

export const J3OptMemNode = Schema.Struct({
  treeId: Schema.String,
  lo: Schema.Number,
  hi: Schema.Number,
  summary: Schema.String,
  stale: Schema.Boolean,
  updatedAt: Schema.String,
});
export type J3OptMemNode = typeof J3OptMemNode.Type;

export const J3OptMemWakeResult = Schema.Struct({
  treeId: Schema.String,
  totalEntries: Schema.Number,
  summaries: Schema.Array(J3OptMemNode),
  recentEntries: Schema.Array(J3OptMemEntry),
  pendingNapSpans: Schema.Array(Schema.Struct({ lo: Schema.Number, hi: Schema.Number })),
  formattedContext: Schema.String,
});
export type J3OptMemWakeResult = typeof J3OptMemWakeResult.Type;

export const J3OptMemNoteInput = Schema.Struct({
  treeId: TrimmedNonEmptyString,
  author: TrimmedNonEmptyString,
  content: TrimmedNonEmptyString,
});
export type J3OptMemNoteInput = typeof J3OptMemNoteInput.Type;

export const J3OptMemNapInput = Schema.Struct({
  treeId: TrimmedNonEmptyString,
  lo: Schema.optionalKey(Schema.Number),
  hi: Schema.optionalKey(Schema.Number),
  summary: Schema.optionalKey(TrimmedNonEmptyString),
});
export type J3OptMemNapInput = typeof J3OptMemNapInput.Type;

export const J3OptMemRecallInput = Schema.Struct({
  treeId: TrimmedNonEmptyString,
  query: TrimmedNonEmptyString,
  mode: Schema.optionalKey(Schema.Literals(["fts", "regex"])),
  limit: Schema.optionalKey(Schema.Number),
});
export type J3OptMemRecallInput = typeof J3OptMemRecallInput.Type;

export const J3OptMemZoomInput = Schema.Struct({
  treeId: TrimmedNonEmptyString,
  lo: Schema.Number,
  hi: Schema.Number,
});
export type J3OptMemZoomInput = typeof J3OptMemZoomInput.Type;

export const J3OptMemForgetInput = Schema.Struct({
  treeId: TrimmedNonEmptyString,
  lo: Schema.Number,
  hi: Schema.Number,
});
export type J3OptMemForgetInput = typeof J3OptMemForgetInput.Type;

export const J3ArtifactKind = Schema.Literals([
  "markdown",
  "code",
  "design",
  "spec",
  "adr",
  "html",
]);
export type J3ArtifactKind = typeof J3ArtifactKind.Type;

export const J3Artifact = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  channelId: Schema.String,
  kind: J3ArtifactKind,
  title: Schema.String,
  content: Schema.String,
  version: Schema.Number,
  syncFilePath: Schema.NullOr(Schema.String),
  updatedBy: Schema.String,
  updatedAt: Schema.String,
});
export type J3Artifact = typeof J3Artifact.Type;

export const J3ArtifactRevision = Schema.Struct({
  artifactId: Schema.String,
  version: Schema.Number,
  content: Schema.String,
  author: Schema.String,
  createdAt: Schema.String,
});
export type J3ArtifactRevision = typeof J3ArtifactRevision.Type;

export const J3CreateArtifactInput = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  slug: Schema.optionalKey(TrimmedNonEmptyString),
  kind: Schema.optionalKey(J3ArtifactKind),
  title: TrimmedNonEmptyString,
  content: Schema.String,
  author: Schema.optionalKey(TrimmedNonEmptyString),
  syncFilePath: Schema.optionalKey(Schema.NullOr(TrimmedString)),
});
export type J3CreateArtifactInput = typeof J3CreateArtifactInput.Type;

export const J3PatchArtifactInput = Schema.Struct({
  idOrSlug: TrimmedNonEmptyString,
  expectedVersion: Schema.Number,
  kind: Schema.optionalKey(J3ArtifactKind),
  title: Schema.optionalKey(TrimmedNonEmptyString),
  content: Schema.String,
  author: Schema.optionalKey(TrimmedNonEmptyString),
  syncFilePath: Schema.optionalKey(Schema.NullOr(TrimmedString)),
});
export type J3PatchArtifactInput = typeof J3PatchArtifactInput.Type;

export const J3DistillChannelInput = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  summary: TrimmedNonEmptyString,
  kind: Schema.optionalKey(J3ArtifactKind),
  author: Schema.optionalKey(TrimmedNonEmptyString),
  upToSeq: Schema.optionalKey(Schema.Number),
});
export type J3DistillChannelInput = typeof J3DistillChannelInput.Type;

export const J3BoardNodeKind = Schema.Literals([
  "idea",
  "component",
  "decision",
  "question",
  "group",
]);
export type J3BoardNodeKind = typeof J3BoardNodeKind.Type;

export const J3BoardNode = Schema.Struct({
  id: Schema.String,
  boardId: Schema.String,
  label: Schema.String,
  kind: J3BoardNodeKind,
  parentGroupId: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
  refUri: Schema.NullOr(Schema.String),
  pinnedX: Schema.NullOr(Schema.Number),
  pinnedY: Schema.NullOr(Schema.Number),
  updatedAt: Schema.String,
});
export type J3BoardNode = typeof J3BoardNode.Type;

export const J3BoardEdge = Schema.Struct({
  id: Schema.String,
  boardId: Schema.String,
  fromNodeId: Schema.String,
  toNodeId: Schema.String,
  label: Schema.NullOr(Schema.String),
});
export type J3BoardEdge = typeof J3BoardEdge.Type;

export const J3BoardLayoutNode = Schema.Struct({
  node: J3BoardNode,
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
  isPinned: Schema.Boolean,
});
export type J3BoardLayoutNode = typeof J3BoardLayoutNode.Type;

export const J3BoardCompiledLayout = Schema.Struct({
  boardId: Schema.String,
  nodes: Schema.Array(J3BoardLayoutNode),
  edges: Schema.Array(J3BoardEdge),
  excalidrawJson: Schema.String,
});
export type J3BoardCompiledLayout = typeof J3BoardCompiledLayout.Type;

export const J3BoardAddNodeInput = Schema.Struct({
  boardId: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  kind: Schema.optionalKey(J3BoardNodeKind),
  parentGroupId: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  status: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  refUri: Schema.optionalKey(Schema.NullOr(TrimmedString)),
});
export type J3BoardAddNodeInput = typeof J3BoardAddNodeInput.Type;

export const J3BoardUpdateNodeInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: Schema.optionalKey(TrimmedNonEmptyString),
  kind: Schema.optionalKey(J3BoardNodeKind),
  parentGroupId: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  status: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  refUri: Schema.optionalKey(Schema.NullOr(TrimmedString)),
});
export type J3BoardUpdateNodeInput = typeof J3BoardUpdateNodeInput.Type;

export const J3BoardPinPositionInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  x: Schema.NullOr(Schema.Number),
  y: Schema.NullOr(Schema.Number),
});
export type J3BoardPinPositionInput = typeof J3BoardPinPositionInput.Type;

export const J3BoardConnectInput = Schema.Struct({
  boardId: TrimmedNonEmptyString,
  fromNodeId: TrimmedNonEmptyString,
  toNodeId: TrimmedNonEmptyString,
  label: Schema.optionalKey(Schema.NullOr(TrimmedString)),
});
export type J3BoardConnectInput = typeof J3BoardConnectInput.Type;

export const J3QueueTaskStatus = Schema.Literals(["todo", "claimed", "blocked", "done"]);
export type J3QueueTaskStatus = typeof J3QueueTaskStatus.Type;

export const J3QueueTask = Schema.Struct({
  id: Schema.Number,
  channelId: Schema.String,
  title: Schema.String,
  details: Schema.NullOr(Schema.String),
  status: J3QueueTaskStatus,
  assigneeAgentId: Schema.NullOr(Schema.String),
  priority: Schema.Number,
  refUri: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type J3QueueTask = typeof J3QueueTask.Type;

export const J3CreateQueueTaskInput = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  details: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  assigneeAgentId: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  priority: Schema.optionalKey(Schema.Number),
  refUri: Schema.optionalKey(Schema.NullOr(TrimmedString)),
});
export type J3CreateQueueTaskInput = typeof J3CreateQueueTaskInput.Type;

export const J3UpdateQueueTaskInput = Schema.Struct({
  id: Schema.Number,
  title: Schema.optionalKey(TrimmedNonEmptyString),
  details: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  status: Schema.optionalKey(J3QueueTaskStatus),
  assigneeAgentId: Schema.optionalKey(Schema.NullOr(TrimmedString)),
  priority: Schema.optionalKey(Schema.Number),
  refUri: Schema.optionalKey(Schema.NullOr(TrimmedString)),
});
export type J3UpdateQueueTaskInput = typeof J3UpdateQueueTaskInput.Type;

export const J3WorkingSetItem = Schema.Struct({
  channelId: Schema.String,
  refUri: Schema.String,
  pinnedAt: Schema.String,
  folder: Schema.NullOr(Schema.String),
  title: Schema.NullOr(Schema.String),
  kind: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.Number),
});
export type J3WorkingSetItem = typeof J3WorkingSetItem.Type;

export const J3EntityLink = Schema.Struct({
  fromUri: Schema.String,
  toUri: Schema.String,
  relation: Schema.String,
});
export type J3EntityLink = typeof J3EntityLink.Type;

export const J3WorkingSetPinInput = Schema.Struct({
  channelId: TrimmedNonEmptyString,
  refUri: TrimmedNonEmptyString,
  folder: Schema.optionalKey(Schema.NullOr(TrimmedString)),
});
export type J3WorkingSetPinInput = typeof J3WorkingSetPinInput.Type;

export const J3EntityLinkInput = Schema.Struct({
  fromUri: TrimmedNonEmptyString,
  toUri: TrimmedNonEmptyString,
  relation: Schema.optionalKey(TrimmedNonEmptyString),
});
export type J3EntityLinkInput = typeof J3EntityLinkInput.Type;

export const J3DelegationMode = Schema.Literals([
  "off",
  "ask",
  "subchats",
  "subchats_and_siblings",
]);
export type J3DelegationMode = typeof J3DelegationMode.Type;

export const J3SiblingPolicy = Schema.Literals(["off", "propose", "auto"]);
export type J3SiblingPolicy = typeof J3SiblingPolicy.Type;

export const J3OversightStance = Schema.Literals(["autonomous", "review", "inbox"]);
export type J3OversightStance = typeof J3OversightStance.Type;

export const J3IsolationDefault = Schema.Literals(["shared", "worktree", "auto"]);
export type J3IsolationDefault = typeof J3IsolationDefault.Type;

export const J3SwarmEffort = Schema.Literals(["solo", "light", "balanced", "deep"]);
export type J3SwarmEffort = typeof J3SwarmEffort.Type;

export const J3DmDeliveryMode = Schema.Literals(["wake", "buffer"]);
export type J3DmDeliveryMode = typeof J3DmDeliveryMode.Type;

export const J3PermissionDecision = Schema.Literals(["deny", "ask", "allow"]);
export type J3PermissionDecision = typeof J3PermissionDecision.Type;

export const J3GlobalMemoryPermission = Schema.Literals(["deny", "read", "ask", "allow"]);
export type J3GlobalMemoryPermission = typeof J3GlobalMemoryPermission.Type;

/**
 * Unified cohesive permission model for an agent across workspace tools, delegation/swarming,
 * cross-agent mutations, and global scope (OptMem + skills/defaults).
 */
export const J3AgentPermissions = Schema.Struct({
  /** Alter files in workspace (correlates with T3 runtimeMode). */
  files: J3PermissionDecision,
  /** Run shell commands (correlates with T3 runtimeMode). */
  shell: J3PermissionDecision,
  /** Spawn subagents / subagent rooms. */
  spawnSubagents: J3PermissionDecision,
  /** Spawn top-level sibling threads. */
  siblingThreads: J3PermissionDecision,
  /** Change another agent's model, instructions, or config. */
  modifyOtherAgents: J3PermissionDecision,
  /** Create/delete/move rooms and share artifacts to other agents' working sets. */
  manageRoomsAndSharing: J3PermissionDecision,
  /** Access shared/global OptMem memory (`mem_global`). */
  globalMemory: J3GlobalMemoryPermission,
  /** Alter global skills, defaults, or workspace-wide settings. */
  globalConfig: J3PermissionDecision,
});
export type J3AgentPermissions = typeof J3AgentPermissions.Type;

/** Default permissions: Allow all except Global scope (and sibling threads stays ask). */
export const DEFAULT_J3_AGENT_PERMISSIONS: J3AgentPermissions = {
  files: "allow",
  shell: "allow",
  spawnSubagents: "allow",
  siblingThreads: "ask",
  modifyOtherAgents: "allow",
  manageRoomsAndSharing: "allow",
  globalMemory: "read",
  globalConfig: "ask",
};

export const J3DelegationPolicy = Schema.Struct({
  mode: J3DelegationMode,
  swarmEffort: Schema.optional(J3SwarmEffort),
  dmDelivery: Schema.optional(J3DmDeliveryMode),
  muted: Schema.optional(Schema.Boolean),
  permissions: Schema.optional(J3AgentPermissions),
  defaultWorker: Schema.NullOr(Schema.String),
  allowedWorkers: Schema.Array(Schema.String),
  maxParallel: Schema.Number,
  maxDepth: Schema.Number,
  isolation: J3IsolationDefault,
  oversight: J3OversightStance,
  siblingPolicy: J3SiblingPolicy,
  maxSiblings: Schema.Number,
  browserProfileId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type J3DelegationPolicy = typeof J3DelegationPolicy.Type;

export const DEFAULT_J3_DELEGATION_POLICY: J3DelegationPolicy = {
  mode: "subchats_and_siblings",
  swarmEffort: "balanced",
  permissions: DEFAULT_J3_AGENT_PERMISSIONS,
  defaultWorker: "opencode/deepseek-v4.1-flash",
  allowedWorkers: ["opencode/deepseek-v4.1-flash"],
  maxParallel: 5,
  maxDepth: 1,
  isolation: "shared",
  oversight: "review",
  siblingPolicy: "propose",
  maxSiblings: 3,
};

export const J3DefaultAgentConfig = Schema.Struct({
  permissions: J3AgentPermissions,
  delegation: J3DelegationPolicy,
});
export type J3DefaultAgentConfig = typeof J3DefaultAgentConfig.Type;

export function resolveJ3AgentPermissions(
  policy: Partial<J3DelegationPolicy> | null | undefined,
  defaults: J3AgentPermissions = DEFAULT_J3_AGENT_PERMISSIONS,
): J3AgentPermissions {
  const base = { ...defaults, ...policy?.permissions };
  // Keep legacy delegation mode / siblingPolicy consistent when permissions were not set explicitly.
  if (!policy?.permissions) {
    if (policy?.mode === "off") base.spawnSubagents = "deny";
    else if (policy?.mode === "ask") base.spawnSubagents = "ask";
    if (policy?.siblingPolicy === "off") base.siblingThreads = "deny";
    else if (policy?.siblingPolicy === "propose") base.siblingThreads = "ask";
    else if (policy?.siblingPolicy === "auto") base.siblingThreads = "allow";
  }
  return base;
}

export const J3SelfRenameInput = Schema.Struct({
  name: TrimmedNonEmptyString,
});
export type J3SelfRenameInput = typeof J3SelfRenameInput.Type;

export const J3SpawnSiblingInput = Schema.Struct({
  sourceChannelId: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  kind: Schema.optionalKey(Schema.Literals(["direct", "group"])),
  initialPrompt: Schema.optionalKey(TrimmedNonEmptyString),
  agentIds: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
});
export type J3SpawnSiblingInput = typeof J3SpawnSiblingInput.Type;

/** Everything the sidebar and chat header show, read in one request. */
export const J3UserProfile = Schema.Struct({
  handle: Schema.String,
});
export type J3UserProfile = typeof J3UserProfile.Type;

export const J3DmBufferMessage = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  body: Schema.String,
  createdAt: Schema.String,
});
export type J3DmBufferMessage = typeof J3DmBufferMessage.Type;

export const J3WorkspaceRoomSummary = Schema.Struct({
  channel: J3Channel,
  botIds: Schema.Array(Schema.String),
  thinkingBotIds: Schema.Array(Schema.String),
  unreadCount: Schema.optional(Schema.Number),
  mentionCount: Schema.optional(Schema.Number),
});
export type J3WorkspaceRoomSummary = typeof J3WorkspaceRoomSummary.Type;

export const J3SubagentProfile = Schema.Struct({
  id: Schema.String,
  handle: Schema.String,
  title: Schema.String,
  parentThreadId: Schema.NullOr(Schema.String),
});
export type J3SubagentProfile = typeof J3SubagentProfile.Type;

export const J3WorkspaceSnapshot = Schema.Struct({
  /** A bot's id is the id of the thread it lives in. */
  bots: Schema.Array(J3Agent),
  rooms: Schema.Array(J3WorkspaceRoomSummary),
  /** Subagent rooms attached beneath their parent thread/channel. */
  subagentRooms: Schema.optional(Schema.Array(J3WorkspaceRoomSummary)),
  /** Clean kebab-case handles and titles for subagent members across rooms. */
  subagentProfiles: Schema.optional(Schema.Array(J3SubagentProfile)),
  policies: Schema.Array(Schema.Struct({ threadId: Schema.String, policyJson: Schema.String })),
  inbox: Schema.Array(J3InboxItem),
  activity: Schema.Array(J3ActivityEvent),
  userHandle: Schema.optional(Schema.String),
  defaultPermissions: Schema.optional(J3AgentPermissions),
  defaultDelegationPolicy: Schema.optional(J3DelegationPolicy),
  dmBufferCounts: Schema.optional(
    Schema.Array(Schema.Struct({ threadId: Schema.String, count: Schema.Number })),
  ),
});
export type J3WorkspaceSnapshot = typeof J3WorkspaceSnapshot.Type;

export class J3OperationError extends Schema.TaggedError<J3OperationError>()("J3OperationError", {
  message: Schema.String,
}) {}

export const J3GraphKind = Schema.Literals(["routine", "graph"]);
export type J3GraphKind = typeof J3GraphKind.Type;

export const J3GraphNodeKind = Schema.Literals([
  "trigger",
  "shell",
  "tool",
  "mcp_tool",
  "browser",
  "gpu_lease",
  "gate",
  "condition",
  "agent",
  "human_approval",
  "artifact_publish",
  "inbox_notify",
]);
export type J3GraphNodeKind = typeof J3GraphNodeKind.Type;

export const J3GraphPortType = Schema.Literals([
  "trigger",
  "json",
  "text",
  "boolean",
  "media",
  "artifact",
  "signal",
]);
export type J3GraphPortType = typeof J3GraphPortType.Type;

export const J3GraphNode = Schema.Struct({
  id: Schema.String,
  kind: J3GraphNodeKind,
  label: Schema.String,
  config: Schema.Record(Schema.String, Schema.Unknown),
  x: Schema.optionalKey(Schema.Number),
  y: Schema.optionalKey(Schema.Number),
  position: Schema.optional(Schema.Struct({ x: Schema.Number, y: Schema.Number })),
  inputType: Schema.optional(J3GraphPortType),
  outputType: Schema.optional(J3GraphPortType),
  outputSchema: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export type J3GraphNode = typeof J3GraphNode.Type;

export const J3GraphEdge = Schema.Struct({
  id: Schema.String,
  from: Schema.String,
  to: Schema.String,
  branch: Schema.optionalKey(Schema.String),
  fromPort: Schema.optional(Schema.String),
  toPort: Schema.optional(Schema.String),
  portType: Schema.optional(J3GraphPortType),
});
export type J3GraphEdge = typeof J3GraphEdge.Type;

export const J3Graph = Schema.Struct({
  id: Schema.String,
  agentId: Schema.NullOr(Schema.String),
  projectId: Schema.NullOr(Schema.String),
  name: Schema.String,
  description: Schema.String,
  enabled: Schema.Boolean,
  kind: J3GraphKind,
  nodes: Schema.Array(J3GraphNode),
  edges: Schema.Array(J3GraphEdge),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type J3Graph = typeof J3Graph.Type;

export const J3CreateGraphInput = Schema.Struct({
  agentId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  projectId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  name: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  enabled: Schema.optionalKey(Schema.Boolean),
  kind: Schema.optionalKey(J3GraphKind),
  nodes: Schema.Array(J3GraphNode),
  edges: Schema.Array(J3GraphEdge),
});
export type J3CreateGraphInput = typeof J3CreateGraphInput.Type;

export const J3UpdateGraphInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  agentId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  projectId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  name: Schema.optionalKey(TrimmedNonEmptyString),
  description: Schema.optionalKey(Schema.String),
  enabled: Schema.optionalKey(Schema.Boolean),
  kind: Schema.optionalKey(J3GraphKind),
  nodes: Schema.optionalKey(Schema.Array(J3GraphNode)),
  edges: Schema.optionalKey(Schema.Array(J3GraphEdge)),
});
export type J3UpdateGraphInput = typeof J3UpdateGraphInput.Type;

export const J3GraphNodeRunStatus = Schema.Literals([
  "pending",
  "running",
  "succeeded",
  "failed",
  "skipped",
  "waiting_approval",
]);
export type J3GraphNodeRunStatus = typeof J3GraphNodeRunStatus.Type;

export const J3GraphNodeRunState = Schema.Struct({
  nodeId: Schema.String,
  status: J3GraphNodeRunStatus,
  startedAt: Schema.optionalKey(Schema.String),
  finishedAt: Schema.optionalKey(Schema.String),
  output: Schema.optionalKey(Schema.Unknown),
  error: Schema.optionalKey(Schema.String),
});
export type J3GraphNodeRunState = typeof J3GraphNodeRunState.Type;

export const J3GraphRunStatus = Schema.Literals([
  "running",
  "waiting_approval",
  "succeeded",
  "failed",
]);
export type J3GraphRunStatus = typeof J3GraphRunStatus.Type;

export const J3GraphRun = Schema.Struct({
  id: Schema.String,
  graphId: Schema.String,
  triggerKind: Schema.String,
  status: J3GraphRunStatus,
  nodeStates: Schema.Record(Schema.String, J3GraphNodeRunState),
  context: Schema.Record(Schema.String, Schema.Unknown),
  startedAt: Schema.String,
  finishedAt: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type J3GraphRun = typeof J3GraphRun.Type;

export const J3RunGraphInput = Schema.Struct({
  triggerKind: Schema.optionalKey(Schema.String),
  input: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});
export type J3RunGraphInput = typeof J3RunGraphInput.Type;

export const J3PluginScope = Schema.Literals(["global", "project"]);
export type J3PluginScope = typeof J3PluginScope.Type;

export const J3PluginManifest = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  version: Schema.optionalKey(TrimmedNonEmptyString),
  description: Schema.optionalKey(Schema.String),
  icon: Schema.optionalKey(Schema.String),
  /** Relative HTML/JS entry file inside the plugin directory (e.g. "index.html"). */
  entry: Schema.optionalKey(TrimmedNonEmptyString),
  /** Optional local URL for a dev/backend service hosted by this plugin (e.g. "http://127.0.0.1:4173"). */
  backendUrl: Schema.optionalKey(TrimmedNonEmptyString),
  /** Optional chat fence tags rendered inline by this plugin (e.g. ["j3-bloodshot"]). */
  chatRenderers: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  /** Optional ref URI schemes owned by this plugin (e.g. ["clip"]). */
  refs: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
});
export type J3PluginManifest = typeof J3PluginManifest.Type;

export const J3InstalledPlugin = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  version: Schema.String,
  description: Schema.String,
  icon: Schema.NullOr(Schema.String),
  scope: J3PluginScope,
  projectId: Schema.NullOr(Schema.String),
  rootDir: Schema.String,
  entryUrl: Schema.NullOr(Schema.String),
  backendUrl: Schema.NullOr(Schema.String),
  chatRenderers: Schema.Array(Schema.String),
  refs: Schema.Array(Schema.String),
});
export type J3InstalledPlugin = typeof J3InstalledPlugin.Type;

export const J3ResolveGraphApprovalInput = Schema.Struct({
  nodeId: TrimmedNonEmptyString,
  decision: Schema.Literals(["approve", "reject"]),
  note: Schema.optionalKey(Schema.String),
});
export type J3ResolveGraphApprovalInput = typeof J3ResolveGraphApprovalInput.Type;
