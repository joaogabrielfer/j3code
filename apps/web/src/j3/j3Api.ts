import {
  J3_CLIENT_CAPABILITY,
  type J3ActivityEvent,
  J3AddChannelMemberInput,
  J3Agent,
  J3Artifact,
  J3ArtifactKind,
  J3ArtifactRevision,
  J3BoardAddNodeInput,
  J3BoardCompiledLayout,
  J3BoardConnectInput,
  J3BoardEdge,
  J3BoardNode,
  J3BoardPinPositionInput,
  J3BoardUpdateNodeInput,
  J3Channel,
  J3ChannelKind,
  J3ChannelMember,
  J3ChannelMessage,
  J3CreateAgentInput,
  J3CreateArtifactInput,
  J3CreateChannelInput,
  J3CreateGraphInput,
  J3CreateInboxItemInput,
  J3CreateQueueTaskInput,
  J3CreateScratchInput,
  J3DefaultAgentConfig,
  J3DelegationPolicy,
  J3AgentPermissions,
  J3DmBufferMessage,
  J3DistillChannelInput,
  J3EnqueueUsageResetInput,
  J3EntityLink,
  J3EntityLinkInput,
  J3Graph,
  J3GraphRun,
  J3InboxItem,
  J3InboxStatus,
  J3InstalledPlugin,
  J3OptMemEntry,
  J3OptMemForgetInput,
  J3OptMemNapInput,
  J3OptMemNode,
  J3OptMemNoteInput,
  J3OptMemRecallInput,
  J3OptMemWakeResult,
  J3OptMemZoomInput,
  J3PatchArtifactInput,
  J3PostChannelMessageInput,
  J3PostChannelMessageResult,
  J3PostScratchMessageInput,
  J3PromoteScratchInput,
  J3PromoteScratchResult,
  J3QueuedMessage,
  J3QueueTask,
  J3QueueTaskStatus,
  J3ResolveGraphApprovalInput,
  J3RunGraphInput,
  J3ScratchChannel,
  J3ScratchMessage,
  J3SpawnSubchatInput,
  J3UpdateAgentInput,
  J3UpdateGraphInput,
  J3UpdateQueuedMessageInput,
  J3UpdateQueueTaskInput,
  J3WorkingSetItem,
  J3WorkingSetPinInput,
  J3WorkspaceSnapshot,
} from "@t3tools/contracts";

import { readDesktopPrimaryBearerToken } from "../environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary/target";

export interface J3ArtifactState {
  readonly artifactId: string;
  readonly state: Record<string, unknown>;
  readonly stateVersion: number;
  readonly events: ReadonlyArray<unknown>;
  readonly updatedAt: string | null;
}

async function j3RawFetch(path: string, init?: RequestInit): Promise<Response> {
  const isDesktop = typeof window !== "undefined" && window.desktopBridge !== undefined;
  // The resolver takes a bare path and would encode the "?".
  const [pathname = path, query] = path.split("?", 2);
  const url = resolvePrimaryEnvironmentHttpUrl(pathname) + (query ? `?${query}` : "");
  const bearerToken = isDesktop ? await readDesktopPrimaryBearerToken().catch(() => null) : null;

  const headers: Record<string, string> = {
    "x-client-capabilities": J3_CLIENT_CAPABILITY,
  };
  if (bearerToken) {
    headers.Authorization = `Bearer ${bearerToken}`;
  }
  if (init?.headers) {
    const incoming = new Headers(init.headers);
    incoming.forEach((value, key) => {
      headers[key] = value;
    });
  }

  return fetch(url, {
    credentials: isDesktop ? "omit" : "include",
    ...init,
    headers,
  });
}

async function j3Fetch<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await j3RawFetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers as Record<string, string> | undefined),
    },
  });
  const text = await response.text();
  let data: (T & { error?: string }) | null = null;
  if (text) {
    try {
      data = JSON.parse(text) as T & { error?: string };
    } catch {
      throw new Error(`J3 API error (${response.status}): ${text.slice(0, 120)}`);
    }
  }
  if (!response.ok) {
    throw new Error(data?.error ?? `J3 API error (${response.status})`);
  }
  return data as T;
}

export const j3Api = {
  async workspace(): Promise<J3WorkspaceSnapshot> {
    return j3Fetch<J3WorkspaceSnapshot>("/api/j3/workspace");
  },

  async makeBot(threadId: string): Promise<J3Agent> {
    const data = await j3Fetch<{ bot: J3Agent }>(`/api/j3/bots/${encodeURIComponent(threadId)}`, {
      method: "POST",
    });
    return data.bot;
  },

  async deleteRoom(channelId: string): Promise<void> {
    await j3Fetch<unknown>(`/api/j3/rooms/${encodeURIComponent(channelId)}`, { method: "DELETE" });
  },

  async removeBot(threadId: string): Promise<void> {
    await j3Fetch<unknown>(`/api/j3/bots/${encodeURIComponent(threadId)}`, { method: "DELETE" });
  },

  async setThreadPolicy(threadId: string, policy: J3DelegationPolicy): Promise<void> {
    await j3Fetch<unknown>(`/api/j3/threads/${encodeURIComponent(threadId)}/policy`, {
      method: "PATCH",
      body: JSON.stringify(policy),
    });
  },

  async getProfile(): Promise<{ readonly handle: string }> {
    return j3Fetch<{ readonly handle: string }>("/api/j3/profile");
  },

  async setUserHandle(handle: string): Promise<{ readonly handle: string }> {
    return j3Fetch<{ readonly handle: string }>("/api/j3/profile", {
      method: "PATCH",
      body: JSON.stringify({ handle }),
    });
  },

  async getDefaultAgentConfig(): Promise<J3DefaultAgentConfig> {
    return j3Fetch<J3DefaultAgentConfig>("/api/j3/defaults/permissions");
  },

  async setDefaultAgentConfig(input: {
    readonly permissions?: J3AgentPermissions;
    readonly delegation?: J3DelegationPolicy;
  }): Promise<J3DefaultAgentConfig> {
    return j3Fetch<J3DefaultAgentConfig>("/api/j3/defaults/permissions", {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  },

  async joinChannelAsUser(channelId: string): Promise<J3Channel> {
    const data = await j3Fetch<{ readonly channel: J3Channel }>(
      `/api/j3/channels/${encodeURIComponent(channelId)}/join`,
      { method: "POST" },
    );
    return data.channel;
  },

  async archiveChannel(
    channelId: string,
    archived = true,
  ): Promise<{ readonly channel: J3Channel }> {
    return j3Fetch<{ readonly channel: J3Channel }>(
      `/api/j3/channels/${encodeURIComponent(channelId)}/archive`,
      {
        method: "POST",
        body: JSON.stringify({ archived }),
      },
    );
  },

  async setChannelAutoArchiveHours(
    channelId: string,
    hours: number | null,
  ): Promise<{ readonly channel: J3Channel }> {
    return j3Fetch<{ readonly channel: J3Channel }>(
      `/api/j3/channels/${encodeURIComponent(channelId)}/auto-archive`,
      {
        method: "PATCH",
        body: JSON.stringify({ hours }),
      },
    );
  },

  async markRoomRead(channelId: string): Promise<void> {
    await j3Fetch<unknown>(`/api/j3/channels/${encodeURIComponent(channelId)}/read`, {
      method: "POST",
    });
  },

  async listDmBuffer(threadId: string): Promise<ReadonlyArray<J3DmBufferMessage>> {
    const data = await j3Fetch<{ readonly items: ReadonlyArray<J3DmBufferMessage> }>(
      `/api/j3/threads/${encodeURIComponent(threadId)}/buffer`,
    );
    return data.items;
  },

  async appendDmBuffer(threadId: string, body: string): Promise<J3DmBufferMessage> {
    const data = await j3Fetch<{ readonly item: J3DmBufferMessage }>(
      `/api/j3/threads/${encodeURIComponent(threadId)}/buffer`,
      {
        method: "POST",
        body: JSON.stringify({ body }),
      },
    );
    return data.item;
  },

  async deleteDmBufferItem(threadId: string, id: string): Promise<void> {
    await j3Fetch<unknown>(
      `/api/j3/threads/${encodeURIComponent(threadId)}/buffer/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
  },

  async flushDmBuffer(
    threadId: string,
    wakeBody?: string,
  ): Promise<{ readonly flushedCount: number; readonly sent: boolean }> {
    return j3Fetch<{ readonly flushedCount: number; readonly sent: boolean }>(
      `/api/j3/threads/${encodeURIComponent(threadId)}/buffer/flush`,
      {
        method: "POST",
        body: JSON.stringify(wakeBody ? { wakeBody } : {}),
      },
    );
  },
  async listScratchChannels(): Promise<ReadonlyArray<J3ScratchChannel>> {
    const data = await j3Fetch<{ channels: ReadonlyArray<J3ScratchChannel> }>("/api/j3/scratch");
    return data.channels;
  },

  async createScratchChannel(input: J3CreateScratchInput = {}): Promise<J3ScratchChannel> {
    const data = await j3Fetch<{ channel: J3ScratchChannel }>("/api/j3/scratch", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return data.channel;
  },

  async listScratchMessages(channelId: string): Promise<ReadonlyArray<J3ScratchMessage>> {
    const data = await j3Fetch<{ messages: ReadonlyArray<J3ScratchMessage> }>(
      `/api/j3/scratch/${encodeURIComponent(channelId)}/messages`,
    );
    return data.messages;
  },

  async postScratchMessage(input: J3PostScratchMessageInput): Promise<J3ScratchMessage> {
    const data = await j3Fetch<{ message: J3ScratchMessage }>(
      `/api/j3/scratch/${encodeURIComponent(input.channelId)}/messages`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
    return data.message;
  },

  async promoteScratchChannel(input: J3PromoteScratchInput): Promise<J3PromoteScratchResult> {
    return j3Fetch<J3PromoteScratchResult>(
      `/api/j3/scratch/${encodeURIComponent(input.channelId)}/promote`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
  },

  async deleteScratchChannel(channelId: string): Promise<void> {
    await j3Fetch<{ ok: boolean }>(`/api/j3/scratch/${encodeURIComponent(channelId)}`, {
      method: "DELETE",
    });
  },
  async listQueuedMessages(filter?: {
    channelId?: string;
    status?: string;
  }): Promise<ReadonlyArray<J3QueuedMessage>> {
    const params = new URLSearchParams();
    if (filter?.channelId) params.set("channelId", filter.channelId);
    if (filter?.status) params.set("status", filter.status);
    const qs = params.toString();
    const data = await j3Fetch<{ items: ReadonlyArray<J3QueuedMessage> }>(
      `/api/j3/queue${qs ? `?${qs}` : ""}`,
    );
    return data.items;
  },

  async enqueueUsageReset(input: J3EnqueueUsageResetInput): Promise<J3QueuedMessage> {
    const data = await j3Fetch<{ item: J3QueuedMessage }>("/api/j3/queue", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return data.item;
  },

  async updateQueuedMessage(input: J3UpdateQueuedMessageInput): Promise<J3QueuedMessage> {
    const data = await j3Fetch<{ item: J3QueuedMessage }>(
      `/api/j3/queue/${encodeURIComponent(input.id)}`,
      {
        method: "PATCH",
        body: JSON.stringify(input),
      },
    );
    return data.item;
  },

  async sendQueuedNow(id: string): Promise<J3QueuedMessage> {
    const data = await j3Fetch<{ item: J3QueuedMessage }>(
      `/api/j3/queue/${encodeURIComponent(id)}/send-now`,
      { method: "POST" },
    );
    return data.item;
  },

  async removeQueuedMessage(id: string): Promise<void> {
    await j3Fetch<{ ok: boolean }>(`/api/j3/queue/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },
  async listAgents(): Promise<ReadonlyArray<J3Agent>> {
    const data = await j3Fetch<{ agents: ReadonlyArray<J3Agent> }>("/api/j3/agents");
    return data.agents;
  },

  async createAgent(input: J3CreateAgentInput): Promise<J3Agent> {
    const data = await j3Fetch<{ agent: J3Agent }>("/api/j3/agents", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return data.agent;
  },

  async updateAgent(input: J3UpdateAgentInput): Promise<J3Agent> {
    const data = await j3Fetch<{ agent: J3Agent }>(
      `/api/j3/agents/${encodeURIComponent(input.id)}`,
      {
        method: "PATCH",
        body: JSON.stringify(input),
      },
    );
    return data.agent;
  },

  async deleteAgent(id: string): Promise<void> {
    await j3Fetch<{ ok: boolean }>(`/api/j3/agents/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },
  async listChannels(filter?: {
    kind?: J3ChannelKind;
    parentChannelId?: string;
  }): Promise<ReadonlyArray<J3Channel>> {
    const params = new URLSearchParams();
    if (filter?.kind) params.set("kind", filter.kind);
    if (filter?.parentChannelId) params.set("parentChannelId", filter.parentChannelId);
    const qs = params.toString();
    const data = await j3Fetch<{ channels: ReadonlyArray<J3Channel> }>(
      `/api/j3/channels${qs ? `?${qs}` : ""}`,
    );
    return data.channels;
  },

  async createChannel(input: J3CreateChannelInput): Promise<J3Channel> {
    const data = await j3Fetch<{ channel: J3Channel }>("/api/j3/channels", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return data.channel;
  },

  async listChannelMembers(channelId: string): Promise<ReadonlyArray<J3ChannelMember>> {
    const data = await j3Fetch<{ members: ReadonlyArray<J3ChannelMember> }>(
      `/api/j3/channels/${encodeURIComponent(channelId)}/members`,
    );
    return data.members;
  },

  async addChannelMember(input: J3AddChannelMemberInput): Promise<J3ChannelMember> {
    const data = await j3Fetch<{ member: J3ChannelMember }>(
      `/api/j3/channels/${encodeURIComponent(input.channelId)}/members`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
    return data.member;
  },

  async joinChannel(channelId: string): Promise<J3Channel> {
    const data = await j3Fetch<{ channel: J3Channel }>(
      `/api/j3/channels/${encodeURIComponent(channelId)}/join`,
      { method: "POST" },
    );
    return data.channel;
  },

  async spawnSubchat(input: J3SpawnSubchatInput): Promise<J3Channel> {
    const data = await j3Fetch<{ channel: J3Channel }>(
      `/api/j3/channels/${encodeURIComponent(input.parentChannelId)}/subchats`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
    return data.channel;
  },

  async listChannelMessages(
    channelId: string,
    viewerId: string = "user",
  ): Promise<ReadonlyArray<J3ChannelMessage>> {
    const qs = viewerId ? `?viewerId=${encodeURIComponent(viewerId)}` : "";
    const data = await j3Fetch<{ messages: ReadonlyArray<J3ChannelMessage> }>(
      `/api/j3/channels/${encodeURIComponent(channelId)}/messages${qs}`,
    );
    return data.messages;
  },

  async postChannelMessage(input: J3PostChannelMessageInput): Promise<J3PostChannelMessageResult> {
    return j3Fetch<J3PostChannelMessageResult>(
      `/api/j3/channels/${encodeURIComponent(input.channelId)}/messages`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
  },

  async broadcastWhisper(messageId: string): Promise<J3ChannelMessage> {
    const data = await j3Fetch<{ message: J3ChannelMessage }>(
      `/api/j3/messages/${encodeURIComponent(messageId)}/broadcast`,
      { method: "POST" },
    );
    return data.message;
  },
  async listInbox(status?: J3InboxStatus): Promise<ReadonlyArray<J3InboxItem>> {
    const qs = status ? `?status=${encodeURIComponent(status)}` : "";
    const data = await j3Fetch<{ items: ReadonlyArray<J3InboxItem> }>(`/api/j3/inbox${qs}`);
    return data.items;
  },

  async pingUserInbox(input: J3CreateInboxItemInput): Promise<J3InboxItem> {
    const data = await j3Fetch<{ item: J3InboxItem }>("/api/j3/inbox", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return data.item;
  },

  async setInboxStatus(id: string, status: J3InboxStatus): Promise<J3InboxItem> {
    const data = await j3Fetch<{ item: J3InboxItem }>(`/api/j3/inbox/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    });
    return data.item;
  },

  async listActivity(limit = 50): Promise<ReadonlyArray<J3ActivityEvent>> {
    const data = await j3Fetch<{ events: ReadonlyArray<J3ActivityEvent> }>(
      `/api/j3/activity?limit=${limit}`,
    );
    return data.events;
  },
  async optMemWake(treeId: string, recentCount = 4): Promise<J3OptMemWakeResult> {
    return j3Fetch<J3OptMemWakeResult>(
      `/api/j3/memory/${encodeURIComponent(treeId)}/wake?recentCount=${recentCount}`,
    );
  },

  async optMemNote(input: J3OptMemNoteInput): Promise<J3OptMemEntry> {
    const data = await j3Fetch<{ entry: J3OptMemEntry }>(
      `/api/j3/memory/${encodeURIComponent(input.treeId)}/note`,
      { method: "POST", body: JSON.stringify(input) },
    );
    return data.entry;
  },

  async optMemNap(input: J3OptMemNapInput): Promise<ReadonlyArray<J3OptMemNode>> {
    const data = await j3Fetch<{ nodes: ReadonlyArray<J3OptMemNode> }>(
      `/api/j3/memory/${encodeURIComponent(input.treeId)}/nap`,
      { method: "POST", body: JSON.stringify(input) },
    );
    return data.nodes;
  },

  async optMemRecall(input: J3OptMemRecallInput): Promise<ReadonlyArray<J3OptMemEntry>> {
    const data = await j3Fetch<{ entries: ReadonlyArray<J3OptMemEntry> }>(
      `/api/j3/memory/${encodeURIComponent(input.treeId)}/recall`,
      { method: "POST", body: JSON.stringify(input) },
    );
    return data.entries;
  },

  async optMemZoom(
    input: J3OptMemZoomInput,
  ): Promise<{ entries: ReadonlyArray<J3OptMemEntry>; nodes: ReadonlyArray<J3OptMemNode> }> {
    return j3Fetch<{ entries: ReadonlyArray<J3OptMemEntry>; nodes: ReadonlyArray<J3OptMemNode> }>(
      `/api/j3/memory/${encodeURIComponent(input.treeId)}/zoom?lo=${input.lo}&hi=${input.hi}`,
    );
  },

  async optMemForget(input: J3OptMemForgetInput): Promise<{ markedCount: number }> {
    return j3Fetch<{ markedCount: number }>(
      `/api/j3/memory/${encodeURIComponent(input.treeId)}/forget`,
      { method: "POST", body: JSON.stringify(input) },
    );
  },

  async optMemListNodes(treeId: string): Promise<ReadonlyArray<J3OptMemNode>> {
    const data = await j3Fetch<{ nodes: ReadonlyArray<J3OptMemNode> }>(
      `/api/j3/memory/${encodeURIComponent(treeId)}/nodes`,
    );
    return data.nodes;
  },
  async listArtifacts(filter?: {
    channelId?: string;
    kind?: J3ArtifactKind;
  }): Promise<ReadonlyArray<J3Artifact>> {
    const params = new URLSearchParams();
    if (filter?.channelId) params.set("channelId", filter.channelId);
    if (filter?.kind) params.set("kind", filter.kind);
    const qs = params.toString();
    const data = await j3Fetch<{ artifacts: ReadonlyArray<J3Artifact> }>(
      `/api/j3/artifacts${qs ? `?${qs}` : ""}`,
    );
    return data.artifacts;
  },

  async getArtifact(idOrSlug: string): Promise<J3Artifact> {
    const data = await j3Fetch<{ artifact: J3Artifact }>(
      `/api/j3/artifacts/${encodeURIComponent(idOrSlug)}`,
    );
    return data.artifact;
  },

  async createArtifact(input: J3CreateArtifactInput): Promise<J3Artifact> {
    const data = await j3Fetch<{ artifact: J3Artifact }>("/api/j3/artifacts", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return data.artifact;
  },

  async patchArtifact(input: J3PatchArtifactInput): Promise<J3Artifact> {
    const data = await j3Fetch<{ artifact: J3Artifact }>(
      `/api/j3/artifacts/${encodeURIComponent(input.idOrSlug)}`,
      { method: "PATCH", body: JSON.stringify(input) },
    );
    return data.artifact;
  },

  async getArtifactState(idOrSlug: string): Promise<J3ArtifactState> {
    const data = await j3Fetch<{ state: J3ArtifactState }>(
      `/api/j3/artifacts/${encodeURIComponent(idOrSlug)}/state`,
    );
    return data.state;
  },

  async patchArtifactState(
    idOrSlug: string,
    input: {
      readonly patch?: Record<string, unknown>;
      readonly event?: unknown;
    },
  ): Promise<J3ArtifactState> {
    const data = await j3Fetch<{ state: J3ArtifactState }>(
      `/api/j3/artifacts/${encodeURIComponent(idOrSlug)}/state`,
      { method: "PATCH", body: JSON.stringify(input) },
    );
    return data.state;
  },

  async listArtifactRevisions(artifactId: string): Promise<ReadonlyArray<J3ArtifactRevision>> {
    const data = await j3Fetch<{ revisions: ReadonlyArray<J3ArtifactRevision> }>(
      `/api/j3/artifacts/${encodeURIComponent(artifactId)}/revisions`,
    );
    return data.revisions;
  },

  async exportArtifactToFile(
    idOrSlug: string,
    targetPath?: string,
  ): Promise<{ artifact: J3Artifact; writtenPath: string }> {
    return j3Fetch<{ artifact: J3Artifact; writtenPath: string }>(
      `/api/j3/artifacts/${encodeURIComponent(idOrSlug)}/export`,
      { method: "POST", body: JSON.stringify({ targetPath }) },
    );
  },

  async distillChannel(
    input: J3DistillChannelInput,
  ): Promise<{ artifact: J3Artifact; collapsedCount: number; refUri: string }> {
    return j3Fetch<{ artifact: J3Artifact; collapsedCount: number; refUri: string }>(
      `/api/j3/channels/${encodeURIComponent(input.channelId)}/distill`,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  async listBoards(): Promise<ReadonlyArray<string>> {
    const data = await j3Fetch<{ boards: ReadonlyArray<string> }>("/api/j3/boards");
    return data.boards;
  },

  async getBoardLayout(boardId: string): Promise<J3BoardCompiledLayout> {
    return j3Fetch<J3BoardCompiledLayout>(`/api/j3/boards/${encodeURIComponent(boardId)}/layout`);
  },

  async addBoardNode(input: J3BoardAddNodeInput): Promise<J3BoardNode> {
    const data = await j3Fetch<{ node: J3BoardNode }>(
      `/api/j3/boards/${encodeURIComponent(input.boardId)}/nodes`,
      { method: "POST", body: JSON.stringify(input) },
    );
    return data.node;
  },

  async updateBoardNode(input: J3BoardUpdateNodeInput): Promise<J3BoardNode> {
    const data = await j3Fetch<{ node: J3BoardNode }>(
      `/api/j3/boards/nodes/${encodeURIComponent(input.id)}`,
      { method: "PATCH", body: JSON.stringify(input) },
    );
    return data.node;
  },

  async pinBoardNodePosition(input: J3BoardPinPositionInput): Promise<J3BoardNode> {
    const data = await j3Fetch<{ node: J3BoardNode }>(
      `/api/j3/boards/nodes/${encodeURIComponent(input.id)}/pin`,
      { method: "POST", body: JSON.stringify(input) },
    );
    return data.node;
  },

  async removeBoardNode(id: string): Promise<void> {
    await j3Fetch<{ ok: boolean }>(`/api/j3/boards/nodes/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  async connectBoardNodes(input: J3BoardConnectInput): Promise<J3BoardEdge> {
    const data = await j3Fetch<{ edge: J3BoardEdge }>(
      `/api/j3/boards/${encodeURIComponent(input.boardId)}/edges`,
      { method: "POST", body: JSON.stringify(input) },
    );
    return data.edge;
  },

  async disconnectBoardEdge(edgeId: string): Promise<void> {
    await j3Fetch<{ ok: boolean }>(`/api/j3/boards/edges/${encodeURIComponent(edgeId)}`, {
      method: "DELETE",
    });
  },

  async updateEdge(edgeId: string, label: string | null): Promise<J3BoardEdge> {
    const data = await j3Fetch<{ edge: J3BoardEdge }>(
      `/api/j3/boards/edges/${encodeURIComponent(edgeId)}`,
      { method: "PATCH", body: JSON.stringify({ label }) },
    );
    return data.edge;
  },
  async listQueueTasks(filter?: {
    channelId?: string;
    status?: J3QueueTaskStatus;
  }): Promise<ReadonlyArray<J3QueueTask>> {
    const params = new URLSearchParams();
    if (filter?.channelId) params.set("channelId", filter.channelId);
    if (filter?.status) params.set("status", filter.status);
    const qs = params.toString();
    const data = await j3Fetch<{ tasks: ReadonlyArray<J3QueueTask> }>(
      `/api/j3/tasks${qs ? `?${qs}` : ""}`,
    );
    return data.tasks;
  },

  async addQueueTask(input: J3CreateQueueTaskInput): Promise<J3QueueTask> {
    const data = await j3Fetch<{ task: J3QueueTask }>("/api/j3/tasks", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return data.task;
  },

  async claimQueueTask(id: number, agentId: string): Promise<J3QueueTask> {
    const data = await j3Fetch<{ task: J3QueueTask }>(`/api/j3/tasks/${id}/claim`, {
      method: "POST",
      body: JSON.stringify({ agentId }),
    });
    return data.task;
  },

  async updateQueueTask(input: J3UpdateQueueTaskInput): Promise<J3QueueTask> {
    const data = await j3Fetch<{ task: J3QueueTask }>(`/api/j3/tasks/${input.id}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
    return data.task;
  },

  async removeQueueTask(id: number): Promise<void> {
    await j3Fetch<{ ok: boolean }>(`/api/j3/tasks/${id}`, { method: "DELETE" });
  },
  async listWorkingSet(channelId: string): Promise<ReadonlyArray<J3WorkingSetItem>> {
    const data = await j3Fetch<{ items: ReadonlyArray<J3WorkingSetItem> }>(
      `/api/j3/channels/${encodeURIComponent(channelId)}/working-set`,
    );
    return data.items;
  },

  async pinWorkingSet(input: J3WorkingSetPinInput): Promise<J3WorkingSetItem> {
    const data = await j3Fetch<{ item: J3WorkingSetItem }>(
      `/api/j3/channels/${encodeURIComponent(input.channelId)}/working-set`,
      { method: "POST", body: JSON.stringify(input) },
    );
    return data.item;
  },

  async unpinWorkingSet(channelId: string, refUri: string): Promise<void> {
    await j3Fetch<{ ok: boolean }>(
      `/api/j3/channels/${encodeURIComponent(channelId)}/working-set?refUri=${encodeURIComponent(refUri)}`,
      { method: "DELETE" },
    );
  },

  async listBacklinks(refUri: string): Promise<ReadonlyArray<J3EntityLink>> {
    const data = await j3Fetch<{ links: ReadonlyArray<J3EntityLink> }>(
      `/api/j3/refs/backlinks?refUri=${encodeURIComponent(refUri)}`,
    );
    return data.links;
  },

  async addEntityLink(input: J3EntityLinkInput): Promise<J3EntityLink> {
    const data = await j3Fetch<{ link: J3EntityLink }>("/api/j3/refs/links", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return data.link;
  },
  async updateDelegationPolicy(channelId: string, policy: J3DelegationPolicy): Promise<J3Channel> {
    const data = await j3Fetch<{ channel: J3Channel }>(
      `/api/j3/channels/${encodeURIComponent(channelId)}/policy`,
      { method: "PATCH", body: JSON.stringify(policy) },
    );
    return data.channel;
  },

  async selfRenameChannel(channelId: string, name: string): Promise<J3Channel> {
    const data = await j3Fetch<{ channel: J3Channel }>(
      `/api/j3/channels/${encodeURIComponent(channelId)}/rename`,
      { method: "PATCH", body: JSON.stringify({ name }) },
    );
    return data.channel;
  },
  async listPlugins(projectId?: string | null): Promise<ReadonlyArray<J3InstalledPlugin>> {
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
    const data = await j3Fetch<{ plugins: ReadonlyArray<J3InstalledPlugin> }>(
      `/api/j3/plugins${qs}`,
    );
    return data.plugins;
  },

  async reloadPlugins(): Promise<ReadonlyArray<J3InstalledPlugin>> {
    const data = await j3Fetch<{ plugins: ReadonlyArray<J3InstalledPlugin> }>(
      "/api/j3/plugins/reload",
      { method: "POST" },
    );
    return data.plugins;
  },

  async rawFetch(path: string, init?: RequestInit): Promise<Response> {
    return j3RawFetch(path, init);
  },

  async fetchPluginHtml(entryUrl: string): Promise<string> {
    const response = await j3RawFetch(entryUrl, {
      headers: { Accept: "text/html, */*" },
    });
    const text = await response.text();
    if (!response.ok) {
      let message = `Plugin load error (${response.status})`;
      try {
        const parsed = JSON.parse(text) as { error?: string; reason?: string; _tag?: string };
        message = parsed.error ?? parsed.reason ?? parsed._tag ?? message;
      } catch {
        if (text.trim().length > 0) message = text.slice(0, 160);
      }
      throw new Error(message);
    }
    return text;
  },

  async listGraphs(filter?: {
    agentId?: string;
    projectId?: string;
  }): Promise<ReadonlyArray<J3Graph>> {
    const params = new URLSearchParams();
    if (filter?.agentId) params.set("agentId", filter.agentId);
    if (filter?.projectId) params.set("projectId", filter.projectId);
    const qs = params.toString();
    const data = await j3Fetch<{ graphs: ReadonlyArray<J3Graph> }>(
      `/api/j3/graphs${qs ? `?${qs}` : ""}`,
    );
    return data.graphs;
  },

  async createGraph(input: J3CreateGraphInput): Promise<J3Graph> {
    const data = await j3Fetch<{ graph: J3Graph }>("/api/j3/graphs", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return data.graph;
  },

  async updateGraph(input: J3UpdateGraphInput): Promise<J3Graph> {
    const data = await j3Fetch<{ graph: J3Graph }>(
      `/api/j3/graphs/${encodeURIComponent(input.id)}`,
      {
        method: "PATCH",
        body: JSON.stringify(input),
      },
    );
    return data.graph;
  },

  async deleteGraph(id: string): Promise<void> {
    await j3Fetch<{ ok: boolean }>(`/api/j3/graphs/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  async runGraph(graphId: string, input: J3RunGraphInput = {}): Promise<J3GraphRun> {
    const data = await j3Fetch<{ run: J3GraphRun }>(
      `/api/j3/graphs/${encodeURIComponent(graphId)}/run`,
      { method: "POST", body: JSON.stringify(input) },
    );
    return data.run;
  },

  async listGraphRuns(graphId: string, limit = 50): Promise<ReadonlyArray<J3GraphRun>> {
    const data = await j3Fetch<{ runs: ReadonlyArray<J3GraphRun> }>(
      `/api/j3/graphs/${encodeURIComponent(graphId)}/runs?limit=${limit}`,
    );
    return data.runs;
  },

  async getGraphRun(runId: string): Promise<J3GraphRun> {
    const data = await j3Fetch<{ run: J3GraphRun }>(
      `/api/j3/graphs/runs/${encodeURIComponent(runId)}`,
    );
    return data.run;
  },

  async resolveGraphApproval(
    runId: string,
    input: J3ResolveGraphApprovalInput,
  ): Promise<J3GraphRun> {
    const data = await j3Fetch<{ run: J3GraphRun }>(
      `/api/j3/graph-runs/${encodeURIComponent(runId)}/approve`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
    return data.run;
  },
};
