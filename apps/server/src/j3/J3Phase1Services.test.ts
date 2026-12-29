// oxlint-disable effecttsgo/global-date-in-effect effecttsgo/node-builtin-import unicorn/require-post-message-target-origin -- Pre-existing J3 Phase 1 test; incremental cleanup tracked separately.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { AgentRegistryService, layer as agentLayer } from "./AgentRegistryService.ts";
import { ChannelOrchestratorService, layer as channelLayer } from "./ChannelOrchestratorService.ts";
import { layer as inboxLayer } from "./InboxActivityService.ts";
import { layerMemory } from "./persistence/J3Database.ts";
import {
  ScratchChannelService,
  layer as scratchLayer,
  resolvePromotedProjectPath,
} from "./ScratchChannelService.ts";
import {
  USAGE_RESET_JITTER_MS,
  UsageResetQueueService,
  layer as queueLayer,
} from "./UsageResetQueueService.ts";

const testLayer = Layer.mergeAll(
  scratchLayer.pipe(Layer.provide(layerMemory), Layer.provide(NodeFileSystem.layer)),
  queueLayer.pipe(Layer.provide(layerMemory)),
);
const channelTestLayer = channelLayer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(agentLayer, inboxLayer, scratchLayer).pipe(
      Layer.provideMerge(layerMemory),
      Layer.provide(NodeFileSystem.layer),
    ),
  ),
);

describe("ScratchChannelService", () => {
  it.effect(
    "creates, posts messages to, and promotes a scratch channel into defaultProjectsDirectory",
    () =>
      Effect.gen(function* () {
        const scratch = yield* ScratchChannelService;
        const tmpProjectsDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "j3-projects-"));

        try {
          const channel = yield* scratch.createScratchChannel({ title: "Quick auth fix" });
          expect(channel.kind).toBe("scratch");
          expect(channel.title).toBe("Quick auth fix");

          const msg1 = yield* scratch.postMessage({
            channelId: channel.id,
            body: "Check token expiry bug",
          });
          const msg2 = yield* scratch.postMessage({
            channelId: channel.id,
            body: "Looks like UTC offset",
          });
          expect(msg1.seq).toBe(1);
          expect(msg2.seq).toBe(2);

          const listed = yield* scratch.listScratchChannels();
          expect(listed.map((c) => c.id)).toContain(channel.id);

          const promoted = yield* scratch.promoteScratchChannel(
            { channelId: channel.id, projectPath: "auth-service", t3ThreadId: "thread_123" },
            { defaultProjectsDirectory: tmpProjectsDir },
          );
          expect(promoted.channel.kind).toBe("direct");
          expect(promoted.channel.t3ThreadId).toBe("thread_123");
          expect(promoted.resolvedProjectPath).toBe(NodePath.join(tmpProjectsDir, "auth-service"));
          expect(NodeFS.existsSync(promoted.resolvedProjectPath!)).toBe(true);

          // Promoted channel should no longer appear in scratch list
          const remaining = yield* scratch.listScratchChannels();
          expect(remaining.map((c) => c.id)).not.toContain(channel.id);
        } finally {
          NodeFS.rmSync(tmpProjectsDir, { recursive: true, force: true });
        }
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect("allocates unique scratch message sequences under concurrent posts", () =>
    Effect.gen(function* () {
      const scratch = yield* ScratchChannelService;
      const channel = yield* scratch.createScratchChannel({ title: "Race" });
      const results = yield* Effect.all(
        Array.from({ length: 10 }, (_, index) =>
          scratch.postMessage({ channelId: channel.id, body: `message ${index}` }),
        ),
        { concurrency: "unbounded" },
      );
      expect(results.map((result) => result.seq).sort((a, b) => a - b)).toEqual(
        Array.from({ length: 10 }, (_, index) => index + 1),
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("rejects posting to, promoting, and deleting non-scratch channels", () =>
    Effect.gen(function* () {
      const channels = yield* ChannelOrchestratorService;
      const scratch = yield* ScratchChannelService;
      const group = yield* channels.createChannel({ kind: "group", title: "real-room" });

      const postExit = yield* Effect.exit(
        scratch.postMessage({ channelId: group.id, body: "should fail" }),
      );
      expect(postExit._tag).toBe("Failure");

      const promoteExit = yield* Effect.exit(
        scratch.promoteScratchChannel({ channelId: group.id }),
      );
      expect(promoteExit._tag).toBe("Failure");

      const deleteExit = yield* Effect.exit(scratch.deleteScratchChannel(group.id));
      expect(deleteExit._tag).toBe("Failure");

      const stillThere = yield* channels.getChannel(group.id);
      expect(stillThere?.kind).toBe("group");
    }).pipe(Effect.provide(channelTestLayer)),
  );

  it("resolves relative project names under defaultProjectsDirectory", () => {
    expect(resolvePromotedProjectPath("my-app", "/home/user/projects")).toBe(
      "/home/user/projects/my-app",
    );
    expect(resolvePromotedProjectPath("/abs/path/app", "/home/user/projects")).toBe(
      "/abs/path/app",
    );
  });
});

describe("ChannelOrchestratorService", () => {
  it.effect("uses the shared mem_<channelId> memory tree id for channels", () =>
    Effect.gen(function* () {
      const channels = yield* ChannelOrchestratorService;
      const group = yield* channels.createChannel({ kind: "group", title: "memory-room" });

      expect(group.memoryTreeId).toBe(`mem_${group.id}`);
      expect(group.memoryTreeId).not.toBe(`mem_chan_${group.id}`);
    }).pipe(Effect.provide(channelTestLayer)),
  );

  it.effect(
    "spawns subagent channels with creator and agent members while user stays unjoined",
    () =>
      Effect.gen(function* () {
        const agents = yield* AgentRegistryService;
        const channels = yield* ChannelOrchestratorService;
        const creator = yield* agents.createAgent({ name: "lead", systemPrompt: "Lead" });
        const helper = yield* agents.createAgent({ name: "helper", systemPrompt: "Helper" });
        const parent = yield* channels.createChannel({ kind: "group", title: "parent-room" });

        const sub = yield* channels.spawnSubchat({
          parentChannelId: parent.id,
          title: "investigate-flake",
          agentIds: [helper.id],
          creatorAgentId: creator.id,
          includeCreator: true,
        });

        expect(sub.kind).toBe("subagent");
        expect(sub.parentChannelId).toBe(parent.id);
        expect(sub.userJoined).toBe(false);
        expect(sub.pingByDefault).toBe(false);
        expect(sub.memoryTreeId).toBe(`mem_${sub.id}`);

        const members = yield* channels.listMembers(sub.id);
        expect(members.some((m) => m.memberKind === "user")).toBe(false);
        expect(
          members
            .filter((m) => m.memberKind === "agent")
            .map((m) => m.memberId)
            .sort(),
        ).toEqual([creator.id, helper.id].sort());
      }).pipe(Effect.provide(channelTestLayer)),
  );

  it.effect(
    "spawnSubchat includes the creator only when requested or when no agentIds are listed",
    () =>
      Effect.gen(function* () {
        const agents = yield* AgentRegistryService;
        const channels = yield* ChannelOrchestratorService;
        const creator = yield* agents.createAgent({ name: "lead", systemPrompt: "Lead" });
        const helper = yield* agents.createAgent({ name: "helper", systemPrompt: "Helper" });
        const parent = yield* channels.createChannel({ kind: "group", title: "parent-room" });
        const agentIdsOf = (channelId: string) =>
          channels.listMembers(channelId).pipe(
            Effect.map((members) =>
              members
                .filter((m) => m.memberKind === "agent")
                .map((m) => m.memberId)
                .sort(),
            ),
          );

        const defaultSub = yield* channels.spawnSubchat({
          parentChannelId: parent.id,
          title: "exclude-default",
          agentIds: [helper.id],
          creatorAgentId: creator.id,
        });
        expect(yield* agentIdsOf(defaultSub.id)).toEqual([helper.id]);

        const explicitFalseSub = yield* channels.spawnSubchat({
          parentChannelId: parent.id,
          title: "exclude-false",
          agentIds: [helper.id],
          creatorAgentId: creator.id,
          includeCreator: false,
        });
        expect(yield* agentIdsOf(explicitFalseSub.id)).toEqual([helper.id]);

        const includedSub = yield* channels.spawnSubchat({
          parentChannelId: parent.id,
          title: "include-true",
          agentIds: [helper.id],
          creatorAgentId: creator.id,
          includeCreator: true,
        });
        expect(yield* agentIdsOf(includedSub.id)).toEqual([creator.id, helper.id].sort());

        const emptyAgentsSub = yield* channels.spawnSubchat({
          parentChannelId: parent.id,
          title: "include-empty",
          agentIds: [],
          creatorAgentId: creator.id,
        });
        expect(yield* agentIdsOf(emptyAgentsSub.id)).toEqual([creator.id]);
      }).pipe(Effect.provide(channelTestLayer)),
  );

  it.effect("joins a channel as the user and creates the user member row", () =>
    Effect.gen(function* () {
      const channels = yield* ChannelOrchestratorService;
      const parent = yield* channels.createChannel({ kind: "group", title: "parent-room" });
      const sub = yield* channels.spawnSubchat({
        parentChannelId: parent.id,
        title: "quiet-subchat",
        agentIds: [],
      });
      expect(sub.userJoined).toBe(false);

      const joined = yield* channels.joinChannelAsUser(sub.id);
      expect(joined.userJoined).toBe(true);
      expect((yield* channels.getChannel(sub.id))?.userJoined).toBe(true);

      const members = yield* channels.listMembers(sub.id);
      const userMember = members.find((m) => m.memberKind === "user" && m.memberId === "user");
      expect(userMember).toBeDefined();
      expect(userMember?.ambientMode).toBe("passive");

      const missingExit = yield* Effect.exit(channels.joinChannelAsUser("chan_missing"));
      expect(missingExit._tag).toBe("Failure");
    }).pipe(Effect.provide(channelTestLayer)),
  );

  it.effect(
    "moves a channel between projects, clears it to null, and rejects unknown channels",
    () =>
      Effect.gen(function* () {
        const channels = yield* ChannelOrchestratorService;
        const channel = yield* channels.createChannel({
          kind: "group",
          title: "movable-room",
          projectId: "proj_initial",
        });
        expect(channel.projectId).toBe("proj_initial");

        const moved = yield* channels.moveChannelProject(channel.id, "proj_other");
        expect(moved.id).toBe(channel.id);
        expect(moved.projectId).toBe("proj_other");
        expect((yield* channels.getChannel(channel.id))?.projectId).toBe("proj_other");

        const cleared = yield* channels.moveChannelProject(channel.id, null);
        expect(cleared.projectId).toBeNull();
        expect((yield* channels.getChannel(channel.id))?.projectId).toBeNull();

        const missing = yield* Effect.flip(
          channels.moveChannelProject("chan_missing", "proj_other"),
        );
        expect(missing._tag).toBe("J3NotFoundError");
      }).pipe(Effect.provide(channelTestLayer)),
  );
});

describe("UsageResetQueueService", () => {
  it.effect("applies +60s jitter, pauses on git HEAD drift, and backs off on retries", () =>
    Effect.gen(function* () {
      const queue = yield* UsageResetQueueService;
      const baseNow = new Date("2026-12-26T10:00:00.000Z");
      const resetAt = "2026-12-26T10:10:00.000Z";

      const item = yield* queue.enqueue(
        {
          channelId: "chan_1",
          providerInstanceId: "claude-default",
          payloadJson: JSON.stringify({ text: "Continue refactor" }),
          workspaceCwd: "/tmp/repo",
          resetAt,
        },
        { now: baseNow, resolveGitHead: async () => "aaaa1111" },
      );

      expect(item.sendAfter).toBe(
        new Date(Date.parse(resetAt) + USAGE_RESET_JITTER_MS).toISOString(),
      );
      expect(item.gitHeadSha).toBe("aaaa1111");

      // Not due yet at resetAt exact (inside 60s jitter window)
      const earlyDue = yield* queue.pollDueMessages({
        now: new Date(resetAt),
        resolveGitHead: async () => "aaaa1111",
      });
      expect(earlyDue).toHaveLength(0);

      // Due after jitter, and HEAD matches -> returned as ready
      const afterJitter = new Date(Date.parse(resetAt) + USAGE_RESET_JITTER_MS + 1_000);
      const ready = yield* queue.pollDueMessages({
        now: afterJitter,
        resolveGitHead: async () => "aaaa1111",
      });
      expect(ready.map((r) => r.id)).toEqual([item.id]);

      // Failure triggers exponential backoff retry
      const retried = yield* queue.recordRetryFailure(item.id, "429 rate limited", afterJitter);
      expect(retried.retryCount).toBe(1);
      expect(retried.status).toBe("waiting");
      expect(retried.sendAfter).toBe(
        new Date(afterJitter.getTime() + USAGE_RESET_JITTER_MS).toISOString(),
      );

      // If git HEAD drifted before retry fires -> paused_drift
      const afterBackoff = new Date(afterJitter.getTime() + USAGE_RESET_JITTER_MS + 1_000);
      const driftedDue = yield* queue.pollDueMessages({
        now: afterBackoff,
        resolveGitHead: async () => "bbbb2222",
      });
      expect(driftedDue).toHaveLength(0);

      const paused = yield* queue.list({ channelId: "chan_1", status: "paused_drift" });
      expect(paused).toHaveLength(1);
      expect(paused[0]?.lastError).toContain("aaaa111");
      expect(paused[0]?.lastError).toContain("bbbb222");
    }).pipe(Effect.provide(testLayer)),
  );
});
