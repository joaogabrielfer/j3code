// oxlint-disable unicorn/require-post-message-target-origin -- channels.postMessage is not Window.postMessage.
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { AgentRegistryService, layer as agentLayer } from "./AgentRegistryService.ts";
import {
  ChannelOrchestratorService,
  bodyPingsUser,
  layer as channelLayer,
  normalizeUserHandle,
  parseChannelMentions,
} from "./ChannelOrchestratorService.ts";
import { InboxActivityService, layer as inboxLayer } from "./InboxActivityService.ts";
import { MobileProjectionService, layer as mobileLayer } from "./MobileProjectionService.ts";
import { layerMemory } from "./persistence/J3Database.ts";

const baseLayer = Layer.mergeAll(agentLayer, inboxLayer).pipe(Layer.provideMerge(layerMemory));
const orchLayer = channelLayer.pipe(Layer.provideMerge(baseLayer));
const testLayer = mobileLayer.pipe(Layer.provideMerge(orchLayer));

describe("parseChannelMentions", () => {
  it("parses @public pings and @whisper! mentions while ignoring codeblocks and emails", () => {
    const mentions = parseChannelMentions(
      "Hey @architect and @coder! check foo@bar.com\n```ts\n// @ignored\n```",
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

        // 3. Private @architect! whisper is invisible to coder
        const whisperRes = yield* channels.postMessage({
          channelId: group.id,
          body: "@architect! keep it simple, don't over-engineer",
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
});
