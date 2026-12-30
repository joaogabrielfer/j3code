// oxlint-disable unicorn/require-post-message-target-origin -- channels.postMessage is not Window.postMessage.
import {
  DEFAULT_J3_AGENT_PERMISSIONS,
  DEFAULT_J3_DELEGATION_POLICY,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  resolveJ3AgentPermissions,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as J3McpHandlers from "../mcp/toolkits/j3/handlers.ts";
import { J3Toolkit } from "../mcp/toolkits/j3/tools.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadWorkspaceService from "../project/ThreadWorkspaceService.ts";
import { AgentRegistryService, layer as agentLayer } from "./AgentRegistryService.ts";
import * as ArtifactService from "./ArtifactService.ts";
import {
  AGENT_HOP_COOLDOWN_MS,
  ChannelOrchestratorService,
  bodyPingsUser,
  computeNextAgentHopCount,
  layer as channelLayer,
  normalizeUserHandle,
  parseChannelMentions,
  slugifySubagentHandle,
} from "./ChannelOrchestratorService.ts";
import * as GraphService from "./GraphService.ts";
import * as HeadlessVerifyService from "./HeadlessVerifyService.ts";
import { InboxActivityService, layer as inboxLayer } from "./InboxActivityService.ts";
import { MobileProjectionService, layer as mobileLayer } from "./MobileProjectionService.ts";
import * as OptMemService from "./OptMemService.ts";
import { layerMemory } from "./persistence/J3Database.ts";
import * as QueueService from "./QueueService.ts";
import { layer as refGraphLayer } from "./RefGraphService.ts";
import * as RoomService from "./RoomService.ts";
import * as SemanticBoardService from "./SemanticBoardService.ts";
import { getJ3EffectivePolicy } from "./threadContext.ts";

const baseLayer = Layer.mergeAll(agentLayer, inboxLayer, refGraphLayer).pipe(
  Layer.provideMerge(layerMemory),
);
const orchLayer = channelLayer.pipe(Layer.provideMerge(baseLayer));
const testLayer = mobileLayer.pipe(Layer.provideMerge(orchLayer));

const threadManagementLayer = Layer.succeed(ThreadManagementService.ThreadManagementService, {
  getThreadShell: (threadId: ThreadId) =>
    Effect.succeed({
      id: threadId,
      title: "coder",
      projectId: ProjectId.make("project:j3-test"),
      archivedAt: null,
      deletedAt: null,
      latestRunId: null,
      activeRunId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    } as unknown as OrchestrationV2ThreadShell),
  listActiveShellIndex: () => Effect.succeed([]),
} as unknown as ThreadManagementService.ThreadManagementService["Service"]);

const makeThreadManagementLayer = (
  shells: ReadonlyArray<OrchestrationV2ThreadShell>,
  messagesByThreadId: ReadonlyMap<
    string,
    ReadonlyArray<{
      readonly role: "user" | "assistant";
      readonly text: string;
      readonly createdAt: string;
    }>
  > = new Map(),
) => {
  const byId = new Map(shells.map((shell) => [String(shell.id), shell]));
  const updatedAt = DateTime.makeUnsafe("2026-12-30T00:00:00.000Z");
  return Layer.succeed(ThreadManagementService.ThreadManagementService, {
    getThreadShell: (threadId: ThreadId) => Effect.succeed(byId.get(String(threadId)) ?? null),
    getProjectThreadRecords: (target: { readonly threadId: ThreadId }) =>
      Effect.succeed({ messages: messagesByThreadId.get(String(target.threadId)) ?? [] }),
    listActiveShellIndex: () =>
      Effect.succeed(
        shells
          .filter((shell) => shell.archivedAt === null && shell.deletedAt === null)
          .map((shell) => ({
            id: shell.id,
            projectId: shell.projectId,
            lineage: shell.lineage,
            settledOverride: null,
            settledAt: null,
            pinnedAt: null,
            pinOrderKey: null,
            snoozedUntil: null,
            mayBeLive: false,
            hasRemoteTasks: false,
            updatedAt,
          })),
      ),
  } as unknown as ThreadManagementService.ThreadManagementService["Service"]);
};

const roomServiceLayer = RoomService.layer.pipe(
  Layer.provideMerge(orchLayer),
  Layer.provideMerge(threadManagementLayer),
);

describe("parseChannelMentions", () => {
  it("parses @public pings and @!whisper mentions while ignoring codeblocks, emails, and trailing exclamation punctuation", () => {
    const mentions = parseChannelMentions(
      "Hey @architect! and @!coder check foo@bar.com\n```ts\n// @ignored\n```",
    );
    expect(mentions).toEqual([
      { handle: "architect", isWhisper: false },
      { handle: "coder", isWhisper: true },
    ]);
  });
});

describe("bodyPingsUser", () => {
  it("matches unicode handles, ASCII folded aliases, @user/@all, and ignores code spans", () => {
    expect(normalizeUserHandle("@ João Silva ")).toBe("joão-silva");
    expect(normalizeUserHandle("  @@@  ")).toBe("user");
    expect(bodyPingsUser("hey @joão can you review?", "joão")).toBe(true);
    expect(bodyPingsUser("hey @joao can you review?", "joão")).toBe(true);
    expect(bodyPingsUser("@JOÃO", "joao")).toBe(true);
    expect(bodyPingsUser("who is @joaozinho?", "joão")).toBe(false);
    expect(bodyPingsUser("ping @user and @all", "joão")).toBe(true);
    expect(bodyPingsUser("see `@joão` in the snippet", "joão")).toBe(false);
    expect(bodyPingsUser("```\n@joão\n```", "joão")).toBe(false);
    expect(bodyPingsUser("```ts\n// @joao\n```", "joão")).toBe(false);
  });
});

describe("computeNextAgentHopCount", () => {
  it("resets after cooldown or a user message and increments within a rapid agent burst", () => {
    const now = Date.parse("2026-12-29T12:00:00.000Z");
    const recent = "2026-12-29T11:59:00.000Z";
    const stale = "2026-12-29T11:55:00.000Z";
    const userRecent = "2026-12-29T11:59:59.000Z";
    const justInsideCooldown = "2026-12-29T11:55:00.001Z";

    expect(computeNextAgentHopCount(undefined, now)).toBe(1);
    expect(
      computeNextAgentHopCount({ senderKind: "user", hopCount: 0, createdAt: userRecent }, now),
    ).toBe(1);
    expect(
      computeNextAgentHopCount({ senderKind: "agent", hopCount: 4, createdAt: recent }, now),
    ).toBe(5);
    expect(
      computeNextAgentHopCount({ senderKind: "agent", hopCount: 4, createdAt: stale }, now),
    ).toBe(1);
    expect(AGENT_HOP_COOLDOWN_MS).toBe(5 * 60_000);
    expect(
      computeNextAgentHopCount(
        { senderKind: "agent", hopCount: 4, createdAt: justInsideCooldown },
        now,
      ),
    ).toBe(5);
  });
});

describe("Phase 2 Services (Agents, Channels, Cursors, Hop Guards, Inbox, Mobile)", () => {
  it.effect(
    "handles ambient vs ping vs whisper, retroactive broadcast, and per-agent read cursors",
    () =>
      Effect.gen(function* () {
        const agents = yield* AgentRegistryService;
        const channels = yield* ChannelOrchestratorService;

        const architect = yield* agents.createAgent({
          name: "Architect",
          systemPrompt: "Design systems",
        });
        const coder = yield* agents.createAgent({
          name: "coder",
          systemPrompt: "Write code",
        });

        const group = yield* channels.createChannel({
          kind: "group",
          title: "Backend Architecture",
          agentIds: [architect.id, coder.id],
        });
        expect(group.pingByDefault).toBe(false);

        // 1. Ambient message wakes nobody (0 tokens)
        const ambientRes = yield* channels.postMessage({
          channelId: group.id,
          body: "FYI we are migrating to SQLite.",
        });
        expect(ambientRes.message.deliveryMode).toBe("ambient");
        expect(ambientRes.wakeAgentIds).toEqual([]);

        // 2. Public @architect ping wakes only architect, visible to everyone
        const pingRes = yield* channels.postMessage({
          channelId: group.id,
          body: "@architect draft the schema",
        });
        expect(pingRes.message.deliveryMode).toBe("ping");
        expect(pingRes.wakeAgentIds).toEqual([architect.id]);
        expect(pingRes.message.visibleTo).toBeNull();

        // Advance coder's cursor to pingRes
        yield* channels.advanceAgentCursor(group.id, coder.id, pingRes.message.id);

        // 3. Private @!architect whisper is invisible to coder
        const whisperRes = yield* channels.postMessage({
          channelId: group.id,
          body: "@!architect keep it simple, don't over-engineer",
        });
        expect(whisperRes.message.deliveryMode).toBe("whisper");
        expect(whisperRes.wakeAgentIds).toEqual([architect.id]);
        expect(whisperRes.message.visibleTo).toContain(architect.id);
        expect(whisperRes.message.visibleTo).not.toContain(coder.id);

        const coderDeltaBeforeBroadcast = yield* channels.compileAgentDelta(group.id, coder.id);
        expect(coderDeltaBeforeBroadcast.entries).toHaveLength(0);

        // 4. Retroactive broadcast makes the whisper appear in coder's delta digest!
        const broadcasted = yield* channels.broadcastWhisper(whisperRes.message.id);
        expect(broadcasted.visibleTo).toBeNull();
        expect(broadcasted.broadcastedAt).not.toBeNull();

        const coderDeltaAfterBroadcast = yield* channels.compileAgentDelta(group.id, coder.id);
        expect(coderDeltaAfterBroadcast.entries).toHaveLength(1);
        expect(coderDeltaAfterBroadcast.entries[0]?.tag).toBe("shared_whisper");
        expect(coderDeltaAfterBroadcast.formattedPromptPrefix).toContain("[shared_whisper]");
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect("enforces maxAgentHops loop guard and escalates to # Inbox", () =>
    Effect.gen(function* () {
      const agents = yield* AgentRegistryService;
      const channels = yield* ChannelOrchestratorService;
      const inbox = yield* InboxActivityService;

      const a1 = yield* agents.createAgent({ name: "bot1", systemPrompt: "Bot 1" });
      const a2 = yield* agents.createAgent({ name: "bot2", systemPrompt: "Bot 2" });

      const group = yield* channels.createChannel({
        kind: "group",
        title: "Loop Test",
        maxAgentHops: 3,
        agentIds: [a1.id, a2.id],
      });

      const res = yield* channels.postMessage({
        channelId: group.id,
        senderKind: "agent",
        senderId: a1.id,
        body: "@bot2 keep iterating",
        hopCount: 3,
      });

      expect(res.escalatedToInbox).toBe(true);
      expect(res.wakeAgentIds).toEqual([]);

      const unread = yield* inbox.listInbox("unread");
      expect(unread).toHaveLength(1);
      expect(unread[0]?.summary).toContain("3 hops");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("increments hops within an agent burst and resets hops after a user message", () =>
    Effect.gen(function* () {
      const agents = yield* AgentRegistryService;
      const channels = yield* ChannelOrchestratorService;

      const a1 = yield* agents.createAgent({ name: "hop1", systemPrompt: "Bot 1" });
      const a2 = yield* agents.createAgent({ name: "hop2", systemPrompt: "Bot 2" });
      const group = yield* channels.createChannel({
        kind: "group",
        title: "Hop Reset Test",
        maxAgentHops: 8,
        agentIds: [a1.id, a2.id],
      });

      const first = yield* channels.postMessage({
        channelId: group.id,
        senderKind: "agent",
        senderId: a1.id,
        body: "@hop2 first",
      });
      expect(first.message.hopCount).toBe(1);

      const second = yield* channels.postMessage({
        channelId: group.id,
        senderKind: "agent",
        senderId: a2.id,
        body: "@hop1 second",
      });
      expect(second.message.hopCount).toBe(2);

      yield* channels.joinChannelAsUser(group.id);
      const fromUser = yield* channels.postMessage({
        channelId: group.id,
        senderKind: "user",
        senderId: "user",
        body: "reset the chain",
      });
      expect(fromUser.message.hopCount).toBe(0);

      const afterUser = yield* channels.postMessage({
        channelId: group.id,
        senderKind: "agent",
        senderId: a1.id,
        body: "@hop2 after user",
      });
      expect(afterUser.message.hopCount).toBe(1);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("does not escalate the hop limit when an agent whispers to the user", () =>
    Effect.gen(function* () {
      const agents = yield* AgentRegistryService;
      const channels = yield* ChannelOrchestratorService;
      const inbox = yield* InboxActivityService;

      const bot = yield* agents.createAgent({ name: "solo", systemPrompt: "Bot" });
      const group = yield* channels.createChannel({
        kind: "group",
        title: "User Whisper Test",
        maxAgentHops: 1,
        agentIds: [bot.id],
      });

      const res = yield* channels.postMessage({
        channelId: group.id,
        senderKind: "agent",
        senderId: bot.id,
        body: "Done, over to you.",
        deliveryMode: "whisper",
        targetAgentIds: ["user"],
        hopCount: 1,
      });

      expect(res.escalatedToInbox).toBe(false);
      expect(res.wakeAgentIds).toEqual(["user"]);
      expect(yield* inbox.listInbox("unread")).toHaveLength(0);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("allocates unique message sequences under concurrent posts", () =>
    Effect.gen(function* () {
      const channels = yield* ChannelOrchestratorService;
      const group = yield* channels.createChannel({ kind: "group", title: "Sequence Race" });

      const results = yield* Effect.all(
        Array.from({ length: 20 }, (_, index) =>
          channels.postMessage({ channelId: group.id, body: `message ${index}` }),
        ),
        { concurrency: "unbounded" },
      );

      expect(results.map((result) => result.message.seq).sort((a, b) => a - b)).toEqual(
        Array.from({ length: 20 }, (_, index) => index + 1),
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "spawns subagent inner chats with user_joined=false until Join, and supports T3 Mobile projection",
    () =>
      Effect.gen(function* () {
        const agents = yield* AgentRegistryService;
        const channels = yield* ChannelOrchestratorService;
        const inbox = yield* InboxActivityService;
        const mobile = yield* MobileProjectionService;

        const coder = yield* agents.createAgent({ name: "coder", systemPrompt: "Code" });
        const parent = yield* channels.createChannel({
          kind: "group",
          title: "Main Room",
          defaultAgentId: coder.id,
          agentIds: [coder.id],
        });

        // Spawn subchat -> user cannot post until joining
        const sub = yield* channels.spawnSubchat({
          parentChannelId: parent.id,
          title: "Investigate flaky test",
          agentIds: [coder.id],
        });
        expect(sub.kind).toBe("subagent");
        expect(sub.userJoined).toBe(false);

        const blockedExit = yield* Effect.exit(
          channels.postMessage({ channelId: sub.id, body: "Trying before join" }),
        );
        expect(blockedExit._tag).toBe("Failure");

        // Join -> user can now post
        const joined = yield* channels.joinChannel(sub.id);
        expect(joined.userJoined).toBe(true);
        const posted = yield* channels.postMessage({ channelId: sub.id, body: "Joined!" });
        expect(posted.message.body).toBe("Joined!");

        // T3 Mobile un-pinged message routes to defaultAgentId
        const mobileInbound = yield* mobile.handleMobileInboundMessage(
          parent.id,
          "Check build from phone",
        );
        expect(mobileInbound.message.deliveryMode).toBe("ping");
        expect(mobileInbound.wakeAgentIds).toEqual([coder.id]);

        // T3 Mobile # Inbox virtual thread reply routes back to originating channel & resolves item
        const inboxItem = yield* inbox.pingUserInbox({
          channelId: parent.id,
          agentId: coder.id,
          summary: "Approve migration?",
        });
        const projectedInbox = yield* mobile.projectInboxThread();
        expect(projectedInbox.unreadCount).toBeGreaterThanOrEqual(1);

        const reply = yield* mobile.replyToInboxFromMobile({
          inboxItemId: inboxItem.id,
          body: "Approved, ship it!",
        });
        expect(reply.resolvedItem.status).toBe("resolved");
        expect(reply.dispatched.wakeAgentIds).toEqual([coder.id]);
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "persists default permissions and delegation policy and merges them into effective permissions",
    () =>
      Effect.gen(function* () {
        const rooms = yield* RoomService.RoomService;

        const initial = yield* rooms.getDefaultAgentConfig();
        expect(initial.permissions).toEqual(DEFAULT_J3_AGENT_PERMISSIONS);
        expect(initial.delegation).toEqual(DEFAULT_J3_DELEGATION_POLICY);

        const permissions = {
          ...DEFAULT_J3_AGENT_PERMISSIONS,
          files: "ask" as const,
          spawnSubagents: "deny" as const,
          globalMemory: "ask" as const,
        };
        const updated = yield* rooms.setDefaultAgentConfig({
          permissions,
          delegation: {
            ...DEFAULT_J3_DELEGATION_POLICY,
            mode: "subchats",
            maxParallel: 2,
            maxDepth: 2,
            siblingPolicy: "off",
          },
        });
        expect(updated.permissions).toEqual(permissions);
        expect(updated.delegation.mode).toBe("subchats");
        expect(updated.delegation.maxParallel).toBe(2);
        expect(updated.delegation.maxDepth).toBe(2);
        expect(updated.delegation.siblingPolicy).toBe("off");
        expect(updated.delegation.permissions).toEqual(permissions);

        const reread = yield* rooms.getDefaultAgentConfig();
        expect(reread).toEqual(updated);
        expect(resolveJ3AgentPermissions(undefined, reread.permissions)).toEqual(permissions);
        expect(
          resolveJ3AgentPermissions({ mode: "off", siblingPolicy: "off" }, reread.permissions),
        ).toMatchObject({
          files: "ask",
          globalMemory: "ask",
          spawnSubagents: "deny",
          siblingThreads: "deny",
        });

        const { permissions: _omittedPermissions, ...delegationBase } = reread.delegation;
        const threadPolicyInput = {
          ...delegationBase,
          mode: "off" as const,
          siblingPolicy: "off" as const,
        };
        const threadPolicy = yield* rooms.setThreadPolicy(
          "thread_phase2_policy",
          threadPolicyInput,
        );
        expect(threadPolicy.t3ThreadId).toBe("thread_phase2_policy");
        expect(getJ3EffectivePolicy("thread_phase2_policy")?.permissions).toMatchObject({
          files: "ask",
          globalMemory: "ask",
          spawnSubagents: "deny",
          siblingThreads: "deny",
        });

        const context = RoomService.botContextText(
          { id: "thread_phase2_policy", name: "coder" },
          true,
          "user",
          threadPolicyInput,
          reread.permissions,
        );
        expect(context).toContain("<permissions>");
        expect(context).toContain("- Global OptMem (mem_global): ask");
      }).pipe(Effect.provide(roomServiceLayer)),
  );

  it.effect("includes subagent rooms and default agent config in the workspace snapshot", () =>
    Effect.gen(function* () {
      const agents = yield* AgentRegistryService;
      const channels = yield* ChannelOrchestratorService;
      const rooms = yield* RoomService.RoomService;

      const coder = yield* agents.createAgent({ name: "coder", systemPrompt: "Code" });
      const parent = yield* channels.createChannel({
        kind: "group",
        title: "Main Room",
        agentIds: [coder.id],
      });
      const sub = yield* channels.spawnSubchat({
        parentChannelId: parent.id,
        title: "Investigate",
        agentIds: [coder.id],
      });

      const snapshot = yield* rooms.snapshot();
      expect(snapshot.rooms.map((room) => room.channel.id)).toEqual([parent.id]);
      expect(snapshot.subagentRooms?.map((room) => room.channel.id)).toEqual([sub.id]);
      expect(snapshot.subagentRooms?.[0]?.botIds).toEqual([coder.id]);
      expect(snapshot.subagentRooms?.[0]?.thinkingBotIds).toEqual([]);
      expect(snapshot.subagentRooms?.[0]?.unreadCount).toBe(0);
      expect(snapshot.subagentRooms?.[0]?.mentionCount).toBe(0);
      expect(snapshot.defaultPermissions).toEqual(DEFAULT_J3_AGENT_PERMISSIONS);
      expect(snapshot.defaultDelegationPolicy).toEqual(DEFAULT_J3_DELEGATION_POLICY);
    }).pipe(Effect.provide(roomServiceLayer)),
  );

  it.effect(
    "keeps a member bot's subagent room visible and lets it post, read, and delete it",
    () =>
      Effect.gen(function* () {
        const agents = yield* AgentRegistryService;
        const channels = yield* ChannelOrchestratorService;
        const rooms = yield* RoomService.RoomService;

        const parent = yield* agents.createAgent({ name: "parent-bot", systemPrompt: "Parent" });
        const member = yield* agents.createAgent({
          name: "subagent-tester",
          systemPrompt: "Tester",
        });
        const sub = yield* channels.spawnSubchat({
          parentChannelId: `thread_${parent.id}`,
          title: "verify-subagent-room",
          agentIds: [member.id],
          creatorAgentId: parent.id,
          includeCreator: true,
        });

        const snapshot = yield* rooms.snapshot();
        const summary = snapshot.subagentRooms?.find((room) => room.channel.id === sub.id);
        expect(summary?.botIds).toContain(member.id);
        expect(summary?.botIds).toContain(parent.id);

        const posted = yield* rooms.post({
          channelId: sub.id,
          body: "subagent room is visible",
          senderKind: "agent",
          senderId: member.id,
        });
        const messages = yield* channels.listMessages(sub.id, member.id);
        expect(messages.map((message) => message.id)).toContain(posted.message.id);

        yield* rooms.deleteRoom(sub.id);
        expect(yield* channels.getChannel(sub.id)).toBeNull();
      }).pipe(Effect.provide(roomServiceLayer)),
  );

  it.effect("backfills a #subagents room for an existing unarchived subagent thread", () =>
    Effect.gen(function* () {
      const parentId = ThreadId.make("parent-thread");
      const childId = ThreadId.make("child-subagent");
      const projectId = ProjectId.make("project:j3-test");
      const baseShell = {
        projectId,
        latestRunId: null,
        activeRunId: null,
        archivedAt: null,
        deletedAt: null,
      };
      const parentShell = {
        ...baseShell,
        id: parentId,
        title: "Parent Thread",
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: parentId },
      } as unknown as OrchestrationV2ThreadShell;
      const childShell = {
        ...baseShell,
        id: childId,
        title: "Child Subagent",
        activeRunId: "run:active-subagent",
        lineage: {
          parentThreadId: parentId,
          relationshipToParent: "subagent",
          rootThreadId: parentId,
        },
      } as unknown as OrchestrationV2ThreadShell;
      const layer = RoomService.layer.pipe(
        Layer.provideMerge(orchLayer),
        Layer.provideMerge(
          makeThreadManagementLayer(
            [parentShell, childShell],
            new Map([
              [
                String(childId),
                [
                  {
                    role: "user",
                    text: "Inspect the docs and summarize findings.",
                    createdAt: "2026-12-29T16:00:00.000Z",
                  },
                  {
                    role: "assistant",
                    text: "Here are the findings from the docs.",
                    createdAt: "2026-12-29T16:01:00.000Z",
                  },
                ],
              ],
            ]),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const rooms = yield* RoomService.RoomService;
        const channels = yield* ChannelOrchestratorService;

        const snapshot = yield* rooms.snapshot();
        const backfilled = snapshot.subagentRooms?.find(
          (room) =>
            room.channel.parentChannelId === `thread_${parentId}` &&
            room.channel.title === "subagents",
        );
        expect(backfilled).toBeDefined();
        expect(backfilled?.channel.kind).toBe("subagent");
        expect(backfilled?.channel.userJoined).toBe(false);
        expect(backfilled?.channel.pingByDefault).toBe(false);
        expect(backfilled?.botIds).toContain(parentId);
        expect(backfilled?.botIds).toContain(childId);
        expect(backfilled?.thinkingBotIds).toContain(childId);

        const members = yield* channels.listMembers(backfilled!.channel.id);
        expect(
          members.some((member) => member.memberKind === "agent" && member.memberId === childId),
        ).toBe(true);

        const portedMessages = yield* channels.listMessages(backfilled!.channel.id, "user");
        expect(portedMessages).toHaveLength(2);
        expect(portedMessages[0]?.senderId).toBe(parentId);
        expect(portedMessages[0]?.body).toContain("@child-subagent");
        expect(portedMessages[0]?.body).toContain("Inspect the docs");
        expect(portedMessages[1]?.senderId).toBe(childId);
        expect(portedMessages[1]?.body).toBe("Here are the findings from the docs.");

        const secondSnapshot = yield* rooms.snapshot();
        const sameParentRooms = secondSnapshot.subagentRooms?.filter(
          (room) => room.channel.parentChannelId === `thread_${parentId}`,
        );
        expect(sameParentRooms).toHaveLength(1);
        expect(sameParentRooms?.[0]?.channel.id).toBe(backfilled?.channel.id);
        const secondMembers = yield* channels.listMembers(backfilled!.channel.id);
        expect(secondMembers.filter((member) => member.memberId === childId)).toHaveLength(1);
        const afterSecondSnapshotMessages = yield* channels.listMessages(
          backfilled!.channel.id,
          "user",
        );
        expect(afterSecondSnapshotMessages).toHaveLength(2);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "archives and unarchives channels and retains archived subagent rooms in snapshot().subagentRooms",
    () =>
      Effect.gen(function* () {
        const agents = yield* AgentRegistryService;
        const channels = yield* ChannelOrchestratorService;
        const rooms = yield* RoomService.RoomService;

        const parent = yield* agents.createAgent({ name: "parent-arch", systemPrompt: "Parent" });
        const group = yield* channels.createChannel({
          kind: "group",
          title: "general-room",
          agentIds: [parent.id],
        });
        const sub = yield* channels.spawnSubchat({
          parentChannelId: `thread_${parent.id}`,
          title: "tiktok-studio",
          agentIds: [parent.id],
        });

        const archivedSub = yield* channels.setChannelArchived(sub.id, true);
        expect(archivedSub.archivedAt).not.toBeNull();
        const archivedGroup = yield* channels.setChannelArchived(group.id, true);
        expect(archivedGroup.archivedAt).not.toBeNull();

        const snapAfterArchive = yield* rooms.snapshot();
        expect(snapAfterArchive.rooms.map((room) => room.channel.id)).not.toContain(group.id);
        const retainedSub = snapAfterArchive.subagentRooms?.find(
          (room) => room.channel.id === sub.id,
        );
        expect(retainedSub).toBeDefined();
        expect(retainedSub?.channel.archivedAt).toBe(archivedSub.archivedAt);

        const unarchivedSub = yield* channels.setChannelArchived(sub.id, false);
        expect(unarchivedSub.archivedAt).toBeNull();
        const snapAfterUnarchive = yield* rooms.snapshot();
        expect(
          snapAfterUnarchive.subagentRooms?.find((room) => room.channel.id === sub.id)?.channel
            .archivedAt,
        ).toBeNull();
      }).pipe(Effect.provide(roomServiceLayer)),
  );

  it.effect(
    "generates clean kebab-case subagentProfiles and wakes subagents via @handle mentions",
    () =>
      Effect.gen(function* () {
        expect(slugifySubagentHandle("Subagent demo beta", "thread:1")).toBe("subagent-demo-beta");
        expect(
          slugifySubagentHandle(
            "thread:delegated-task:command%3Amcp-1234",
            "thread:delegated-task:command%3Amcp-1234",
          ),
        ).toMatch(/^subagent-[a-f0-9]{6}$/);

        const parentId = ThreadId.make("parent-handles");
        const betaId = ThreadId.make("thread:delegated-task:command%3Amcp-beta");
        const rawId = ThreadId.make("thread:delegated-task:command%3Amcp-raw");
        const projectId = ProjectId.make("project:j3-test");
        const baseShell = {
          projectId,
          latestRunId: null,
          activeRunId: null,
          archivedAt: null,
          deletedAt: null,
        };
        const parentShell = {
          ...baseShell,
          id: parentId,
          title: "Parent Lead",
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: parentId },
        } as unknown as OrchestrationV2ThreadShell;
        const betaShell = {
          ...baseShell,
          id: betaId,
          title: "Subagent demo beta",
          lineage: {
            parentThreadId: parentId,
            relationshipToParent: "subagent",
            rootThreadId: parentId,
          },
        } as unknown as OrchestrationV2ThreadShell;
        const rawShell = {
          ...baseShell,
          id: rawId,
          title: "thread:delegated-task:command%3Amcp-raw",
          lineage: {
            parentThreadId: parentId,
            relationshipToParent: "subagent",
            rootThreadId: parentId,
          },
        } as unknown as OrchestrationV2ThreadShell;

        const layer = RoomService.layer.pipe(
          Layer.provideMerge(orchLayer),
          Layer.provideMerge(makeThreadManagementLayer([parentShell, betaShell, rawShell])),
        );

        yield* Effect.gen(function* () {
          const rooms = yield* RoomService.RoomService;
          const snapshot = yield* rooms.snapshot();
          const room = snapshot.subagentRooms?.find(
            (candidate) => candidate.channel.parentChannelId === `thread_${parentId}`,
          );
          expect(room).toBeDefined();

          const profiles = snapshot.subagentProfiles ?? [];
          const betaProfile = profiles.find((profile) => profile.id === betaId);
          const rawProfile = profiles.find((profile) => profile.id === rawId);
          expect(betaProfile).toEqual({
            id: betaId,
            handle: "subagent-demo-beta",
            title: "Subagent demo beta",
            parentThreadId: parentId,
          });
          expect(rawProfile?.handle).toMatch(/^subagent-[a-f0-9]{6}$/);
          expect(rawProfile?.handle).not.toContain("delegated-task");
          expect(rawProfile?.title).toBe(rawProfile?.handle);

          const pingResult = yield* rooms.post({
            channelId: room!.channel.id,
            senderKind: "agent",
            senderId: parentId,
            body: "@subagent-demo-beta please verify the export",
          });
          expect(pingResult.message.deliveryMode).toBe("ping");
          expect(pingResult.wakeAgentIds).toEqual([betaId]);

          const whisperResult = yield* rooms.post({
            channelId: room!.channel.id,
            senderKind: "agent",
            senderId: parentId,
            body: "@!subagent-demo-beta private follow-up",
          });
          expect(whisperResult.message.deliveryMode).toBe("whisper");
          expect(whisperResult.wakeAgentIds).toEqual([betaId]);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect("does not duplicate a subagent already placed in a topic room into #subagents", () =>
    Effect.gen(function* () {
      const parentId = ThreadId.make("parent-multi");
      const topicChildId = ThreadId.make("child-tiktok");
      const ungroupedChildId = ThreadId.make("child-general");
      const projectId = ProjectId.make("project:j3-test");
      const baseShell = {
        projectId,
        latestRunId: null,
        activeRunId: null,
        archivedAt: null,
        deletedAt: null,
      };
      const parentShell = {
        ...baseShell,
        id: parentId,
        title: "Coordinator",
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: parentId },
      } as unknown as OrchestrationV2ThreadShell;
      const topicChildShell = {
        ...baseShell,
        id: topicChildId,
        title: "TikTok Editor",
        lineage: {
          parentThreadId: parentId,
          relationshipToParent: "subagent",
          rootThreadId: parentId,
        },
      } as unknown as OrchestrationV2ThreadShell;
      const ungroupedChildShell = {
        ...baseShell,
        id: ungroupedChildId,
        title: "General Helper",
        lineage: {
          parentThreadId: parentId,
          relationshipToParent: "subagent",
          rootThreadId: parentId,
        },
      } as unknown as OrchestrationV2ThreadShell;

      const layer = RoomService.layer.pipe(
        Layer.provideMerge(orchLayer),
        Layer.provideMerge(
          makeThreadManagementLayer([parentShell, topicChildShell, ungroupedChildShell]),
        ),
      );

      yield* Effect.gen(function* () {
        const channels = yield* ChannelOrchestratorService;
        const rooms = yield* RoomService.RoomService;

        const topicRoom = yield* channels.spawnSubchat({
          parentChannelId: `thread_${parentId}`,
          title: "tiktok-studio",
          agentIds: [topicChildId],
          creatorAgentId: parentId,
          includeCreator: true,
        });

        const snapshot = yield* rooms.snapshot();
        const parentRooms = (snapshot.subagentRooms ?? []).filter(
          (room) => room.channel.parentChannelId === `thread_${parentId}`,
        );
        expect(parentRooms.map((room) => room.channel.title).sort()).toEqual([
          "subagents",
          "tiktok-studio",
        ]);

        const topicMembers = yield* channels.listMembers(topicRoom.id);
        expect(topicMembers.map((member) => member.memberId)).toContain(topicChildId);

        const defaultRoom = parentRooms.find((room) => room.channel.title === "subagents");
        expect(defaultRoom).toBeDefined();
        const defaultMembers = yield* channels.listMembers(defaultRoom!.channel.id);
        expect(defaultMembers.map((member) => member.memberId)).toContain(ungroupedChildId);
        expect(defaultMembers.map((member) => member.memberId)).not.toContain(topicChildId);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "opens and reuses an agent_dm (foo:bar), enforces the 2-agent cap, and includes active & archived agent_dms in snapshot",
    () =>
      Effect.gen(function* () {
        const agents = yield* AgentRegistryService;
        const channels = yield* ChannelOrchestratorService;
        const rooms = yield* RoomService.RoomService;

        const foo = yield* agents.createAgent({ name: "foo", systemPrompt: "Foo" });
        const bar = yield* agents.createAgent({ name: "bar", systemPrompt: "Bar" });
        const baz = yield* agents.createAgent({ name: "baz", systemPrompt: "Baz" });

        const opened = yield* rooms.openOrReuseAgentDm({
          creatorAgentId: foo.id,
          targetAgentId: bar.id,
        });
        expect(opened.reused).toBe(false);
        expect(opened.channel.kind).toBe("agent_dm");
        expect(opened.channel.title).toBe("foo:bar");
        expect(opened.channel.projectId).toBeNull();
        expect(opened.channel.userJoined).toBe(false);
        expect(opened.channel.pingByDefault).toBe(true);
        expect(opened.channel.creatorAgentId).toBe(foo.id);
        expect(opened.channel.autoArchiveAfterHours).toBe(24);

        // Reusing from the opposite direction returns the same active 1:1 channel.
        const reused = yield* rooms.openOrReuseAgentDm({
          creatorAgentId: bar.id,
          targetAgentId: foo.id,
          autoArchiveHours: 48,
        });
        expect(reused.reused).toBe(true);
        expect(reused.channel.id).toBe(opened.channel.id);
        expect(reused.channel.autoArchiveAfterHours).toBe(48);

        // Strictly reject adding a 3rd agent member.
        const thirdExit = yield* Effect.exit(
          channels.addMember({
            channelId: opened.channel.id,
            memberKind: "agent",
            memberId: baz.id,
          }),
        );
        expect(thirdExit._tag).toBe("Failure");

        // Active agent_dm appears in snapshot().rooms.
        const snapActive = yield* rooms.snapshot();
        const activeEntry = snapActive.rooms.find((r) => r.channel.id === opened.channel.id);
        expect(activeEntry?.channel.kind).toBe("agent_dm");
        expect(activeEntry?.channel.archivedAt).toBeNull();

        // Archived agent_dm also remains in snapshot().rooms for the Archived section.
        yield* channels.setChannelArchived(opened.channel.id, true);
        const snapArchived = yield* rooms.snapshot();
        const archivedEntry = snapArchived.rooms.find((r) => r.channel.id === opened.channel.id);
        expect(archivedEntry?.channel.kind).toBe("agent_dm");
        expect(archivedEntry?.channel.archivedAt).not.toBeNull();
      }).pipe(Effect.provide(roomServiceLayer)),
  );

  it.effect(
    "lets creator archive agent_dm immediately while non-creator sends an archive request ping",
    () =>
      Effect.gen(function* () {
        const agents = yield* AgentRegistryService;
        const channels = yield* ChannelOrchestratorService;
        const toolkit = yield* J3Toolkit;

        const alice = yield* agents.createAgent({ name: "alice", systemPrompt: "Alice" });
        const bob = yield* agents.createAgent({ name: "bob", systemPrompt: "Bob" });

        const scopeFor = (agentId: string): McpInvocationContext.McpInvocationScope => ({
          environmentId: EnvironmentId.make("env:test"),
          capabilities: new Set(),
          issuedAt: 1_700_000_000_000,
          requestNamespace: "test",
          thread: {
            threadId: ThreadId.make(agentId),
            providerSessionId: "sess:test",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: undefined,
        });

        const dmParts = yield* toolkit
          .handle("agent_dm", { targetAgent: "bob", message: "Quick handoff" })
          .pipe(
            Stream.unwrap,
            Stream.runCollect,
            Effect.provideService(McpInvocationContext.McpInvocationContext, scopeFor(alice.id)),
          );
        const dmRes = dmParts.at(-1);
        expect(dmRes?.result).toMatchObject({ title: "alice:bob", reused: false });
        expect(dmRes?.isFailure).toBe(false);
        if (!dmRes || dmRes.isFailure || !("channelId" in dmRes.result)) return;
        const dmChannelId = dmRes.result.channelId;
        expect(dmRes.result.title).toBe("alice:bob");
        expect(dmRes.result.reused).toBe(false);

        // Non-creator (bob) requesting archive pings creator instead of force-closing.
        const bobParts = yield* toolkit
          .handle("channel_archive", { channelId: dmChannelId })
          .pipe(
            Stream.unwrap,
            Stream.runCollect,
            Effect.provideService(McpInvocationContext.McpInvocationContext, scopeFor(bob.id)),
          );
        const bobArchive = bobParts.at(-1);
        expect(bobArchive?.isFailure).toBe(false);
        if (!bobArchive || bobArchive.isFailure || !("archived" in bobArchive.result)) return;
        expect(bobArchive.result.archived).toBe(false);
        expect(bobArchive.result.archiveRequested).toBe(true);
        expect(bobArchive.result.archivedAt).toBeNull();
        expect((yield* channels.getChannel(dmChannelId))?.archivedAt).toBeNull();

        const messagesAfterRequest = yield* channels.listMessages(dmChannelId);
        const requestMsg = messagesAfterRequest.at(-1);
        expect(requestMsg?.senderId).toBe(bob.id);
        expect(requestMsg?.body).toContain("Ready to archive");
        expect(requestMsg?.targetAgentIds).toContain(alice.id);

        // Creator (alice) archives immediately.
        const aliceParts = yield* toolkit
          .handle("channel_archive", { channelId: dmChannelId })
          .pipe(
            Stream.unwrap,
            Stream.runCollect,
            Effect.provideService(McpInvocationContext.McpInvocationContext, scopeFor(alice.id)),
          );
        const aliceArchive = aliceParts.at(-1);
        expect(aliceArchive?.isFailure).toBe(false);
        if (!aliceArchive || aliceArchive.isFailure || !("archived" in aliceArchive.result)) return;
        expect(aliceArchive.result.archived).toBe(true);
        expect(aliceArchive.result.archivedAt).not.toBeNull();
        expect((yield* channels.getChannel(dmChannelId))?.archivedAt).not.toBeNull();
      }).pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(J3McpHandlers.layer).pipe(
            Layer.provideMerge(
              RoomService.layer.pipe(
                Layer.provideMerge(orchLayer),
                Layer.provideMerge(
                  Layer.succeed(ThreadManagementService.ThreadManagementService, {
                    getThreadShell: (threadId: ThreadId) =>
                      Effect.succeed({
                        id: threadId,
                        title: String(threadId),
                        projectId: ProjectId.make("project:j3-test"),
                        providerInstanceId: ProviderInstanceId.make("codex"),
                        archivedAt: null,
                        deletedAt: null,
                        latestRunId: null,
                        activeRunId: RunId.make("run:mcp-test"),
                        status: "running",
                        runtimeMode: "full-access",
                        interactionMode: "default",
                        lineage: {
                          parentThreadId: null,
                          relationshipToParent: null,
                          rootThreadId: threadId,
                        },
                      } as unknown as OrchestrationV2ThreadShell),
                    listActiveShellIndex: () => Effect.succeed([]),
                  } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
                ),
              ),
            ),
            Layer.provideMerge(
              Layer.mergeAll(
                Layer.succeed(
                  ThreadWorkspaceService.ThreadWorkspaceService,
                  {} as ThreadWorkspaceService.ThreadWorkspaceService["Service"],
                ),
                Layer.succeed(
                  ArtifactService.ArtifactService,
                  {} as ArtifactService.ArtifactService["Service"],
                ),
                Layer.succeed(
                  GraphService.GraphService,
                  {} as GraphService.GraphService["Service"],
                ),
                Layer.succeed(
                  HeadlessVerifyService.HeadlessVerifyService,
                  {} as HeadlessVerifyService.HeadlessVerifyService["Service"],
                ),
                Layer.succeed(
                  OptMemService.OptMemService,
                  {} as OptMemService.OptMemService["Service"],
                ),
                Layer.succeed(
                  QueueService.QueueService,
                  {} as QueueService.QueueService["Service"],
                ),
                Layer.succeed(
                  SemanticBoardService.SemanticBoardService,
                  {} as SemanticBoardService.SemanticBoardService["Service"],
                ),
              ),
            ),
          ),
        ),
      ),
  );

  it.effect(
    "autoArchiveInactiveAgentDms archives stale 1:1s and respects disabled or custom autoArchiveAfterHours",
    () =>
      Effect.gen(function* () {
        const agents = yield* AgentRegistryService;
        const channels = yield* ChannelOrchestratorService;
        const rooms = yield* RoomService.RoomService;

        const a = yield* agents.createAgent({ name: "alpha", systemPrompt: "A" });
        const b = yield* agents.createAgent({ name: "beta", systemPrompt: "B" });
        const c = yield* agents.createAgent({ name: "gamma", systemPrompt: "C" });

        // 1. Default 24h DM
        const dmDefault = yield* rooms.openOrReuseAgentDm({
          creatorAgentId: a.id,
          targetAgentId: b.id,
        });
        // 2. Custom 48h DM
        const dmCustom = yield* rooms.openOrReuseAgentDm({
          creatorAgentId: a.id,
          targetAgentId: c.id,
          autoArchiveHours: 48,
        });
        // 3. Disabled (null) DM
        const dmDisabled = yield* rooms.openOrReuseAgentDm({
          creatorAgentId: b.id,
          targetAgentId: c.id,
        });
        const disabledUpdated = yield* channels.setChannelAutoArchiveHours(
          dmDisabled.channel.id,
          null,
        );
        expect(disabledUpdated.autoArchiveAfterHours).toBeNull();

        const baseTime = DateTime.makeUnsafe(dmDefault.channel.updatedAt);

        // At +25h: only dmDefault (24h) should auto-archive.
        const archivedAt25h = yield* channels.autoArchiveInactiveAgentDms(
          DateTime.formatIso(DateTime.add(baseTime, { hours: 25 })),
        );
        expect(archivedAt25h).toEqual([dmDefault.channel.id]);
        expect((yield* channels.getChannel(dmDefault.channel.id))?.archivedAt).not.toBeNull();
        expect((yield* channels.getChannel(dmCustom.channel.id))?.archivedAt).toBeNull();
        expect((yield* channels.getChannel(dmDisabled.channel.id))?.archivedAt).toBeNull();

        // At +50h: dmCustom (48h) auto-archives, while dmDisabled (null) stays active.
        const archivedAt50h = yield* channels.autoArchiveInactiveAgentDms(
          DateTime.formatIso(DateTime.add(baseTime, { hours: 50 })),
        );
        expect(archivedAt50h).toEqual([dmCustom.channel.id]);
        expect((yield* channels.getChannel(dmCustom.channel.id))?.archivedAt).not.toBeNull();
        expect((yield* channels.getChannel(dmDisabled.channel.id))?.archivedAt).toBeNull();
      }).pipe(Effect.provide(roomServiceLayer)),
  );
});
