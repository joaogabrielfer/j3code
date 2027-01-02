// oxlint-disable effecttsgo/deterministic-keys effecttsgo/node-builtin-import effecttsgo/global-date-in-effect unicorn/require-post-message-target-origin -- J3 service namespace and channels.postMessage (not Window.postMessage).
import {
  CommandId,
  DEFAULT_J3_AGENT_PERMISSIONS,
  DEFAULT_J3_DELEGATION_POLICY,
  J3AgentPermissions,
  J3DelegationPolicy,
  J3OperationError,
  MessageId,
  ThreadId,
  resolveJ3AgentPermissions,
  type J3Agent,
  type J3Channel,
  type J3ChannelMember,
  type J3DefaultAgentConfig,
  type J3DmBufferMessage,
  type J3PostChannelMessageInput,
  type J3PostChannelMessageResult,
  type J3SubagentProfile,
  type J3WorkspaceSnapshot,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as NodeCrypto from "node:crypto";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import { AgentRegistryService, normalizeAgentHandle } from "./AgentRegistryService.ts";
import {
  ChannelOrchestratorService,
  bodyPingsUser,
  computeNextAgentHopCount,
  normalizeUserHandle,
  slugifySubagentHandle,
} from "./ChannelOrchestratorService.ts";
import { InboxActivityService } from "./InboxActivityService.ts";
import { J3Database } from "./persistence/J3Database.ts";
import { RefGraphService } from "./RefGraphService.ts";
import {
  J3_TOOLS_PLAYBOOK_TEXT,
  isJ3RoomWorkerThread,
  registerJ3CrossDmPingHandler,
  registerJ3RoomWorkerThread,
  setJ3DefaultPolicy,
  setJ3ThreadContextPart,
  setJ3ThreadPolicyCache,
  setJ3TurnContext,
  setRegisteredJ3Bot,
} from "./threadContext.ts";

const REPLY_TIMEOUT_MS = 30 * 60_000;
const NO_REPLY = "NO_REPLY";
const MAX_HANDLE = 40;
const UNTITLED = "new-thread";
const PROVISIONAL_NAME = /^bot-[a-z0-9]{6}$/;
const PROVISIONAL_BOT_HANDLE = /^bot-[0-9a-f]{6}$/;
const VALID_BOT_HANDLE = /^[a-z0-9]+(?:-[a-z0-9]+){0,3}$/;
const SCRATCH_INACTIVE_ARCHIVE_MS = 24 * 60 * 60 * 1000;
const PROJECT_AGENT_INACTIVE_ARCHIVE_MS = 7 * 24 * 60 * 60 * 1000;
const AUTO_ARCHIVE_SWEEP_INTERVAL_MS = 5 * 60 * 1000;
const explicitThreadPolicyIds = new Set<string>();
let threadPolicyCacheSynced = false;

export const hasExplicitJ3ThreadPolicy = (threadId: string): boolean =>
  explicitThreadPolicyIds.has(threadId);

export const isJ3ThreadPolicyCacheSynced = (): boolean => threadPolicyCacheSynced;

const decodePolicy = Schema.decodeUnknownOption(Schema.fromJsonString(J3DelegationPolicy));
const decodePermissions = Schema.decodeUnknownOption(Schema.fromJsonString(J3AgentPermissions));
const encodePolicy = Schema.encodeSync(Schema.fromJsonString(J3DelegationPolicy));
const encodePermissions = Schema.encodeSync(Schema.fromJsonString(J3AgentPermissions));

const EFFORT_HINT: Record<string, string> = {
  light: "Prefer working directly; spawn subagents only when clearly worthwhile.",
  balanced: "Split independent subtasks across subagents naturally when helpful.",
  deep: "Proactively fan out parallel subagents for research, audits, and independent work.",
};

export const delegationPolicyText = (policy: J3DelegationPolicy): string =>
  policy.mode === "off" || policy.swarmEffort === "solo"
    ? "<delegation_policy>\nWork alone in this thread: start no subagents or delegated tasks.\n</delegation_policy>"
    : [
        "<delegation_policy>",
        "The user set these delegation preferences for this thread:",
        ...(policy.swarmEffort && EFFORT_HINT[policy.swarmEffort]
          ? [
              `- Swarm effort (propensity tip): ${policy.swarmEffort}: ${EFFORT_HINT[policy.swarmEffort]}`,
            ]
          : []),
        `- Max subagents (hard ceiling): at most ${policy.maxParallel} running in parallel, ${policy.maxDepth} level deep.`,
        policy.allowedWorkers.length > 0
          ? `- Allowed subagent models: ${policy.allowedWorkers.join(", ")}.`
          : "- Subagent models: you may choose whichever models fit each task.",
        policy.isolation === "worktree"
          ? "- Checkout isolation: give each subagent its own worktree."
          : policy.isolation === "shared"
            ? "- Checkout isolation: subagents share this checkout, so give each its own files."
            : "- Checkout isolation: choose a shared checkout or a worktree per task.",
        policy.oversight === "review"
          ? "- Review: review subagent work yourself before reporting it."
          : "- Review: subagent results need no separate review.",
        policy.siblingPolicy === "auto"
          ? `- New threads: you may start up to ${policy.maxSiblings} new top-level threads.`
          : policy.siblingPolicy === "propose"
            ? "- New threads: ask before starting a new top-level thread."
            : "- New threads: start no new top-level threads.",
        "</delegation_policy>",
      ].join("\n");

export const permissionsText = (
  permissions: J3AgentPermissions,
  policy: J3DelegationPolicy | null = null,
): string => {
  const swarmLimits = policy
    ? ` (max ${policy.maxParallel} parallel, depth ${policy.maxDepth})`
    : "";
  const siblingLimit =
    policy && policy.siblingPolicy === "auto" ? ` (up to ${policy.maxSiblings})` : "";
  return [
    "<permissions>",
    "Your effective permissions:",
    `- Workspace files: ${permissions.files}`,
    `- Shell commands: ${permissions.shell}`,
    `- Spawn subagents: ${permissions.spawnSubagents}${swarmLimits}`,
    `- Spawn sibling threads: ${permissions.siblingThreads}${siblingLimit}`,
    `- Modify other agents: ${permissions.modifyOtherAgents}`,
    `- Manage rooms and sharing: ${permissions.manageRoomsAndSharing}`,
    `- Global OptMem (mem_global): ${permissions.globalMemory}`,
    `- Global config and defaults: ${permissions.globalConfig}`,
    "</permissions>",
  ].join("\n");
};

export const botContextText = (
  bot: Pick<J3Agent, "id" | "name">,
  named: boolean,
  userHandle = "user",
  policy: J3DelegationPolicy | null = null,
  defaultPermissions: J3AgentPermissions = DEFAULT_J3_AGENT_PERMISSIONS,
): string => {
  const permissions = resolveJ3AgentPermissions(policy, defaultPermissions);
  return [
    "<persistent_bot>",
    named
      ? `You are @${bot.name}, a persistent bot. This thread is your home and stays open across tasks.`
      : `You are a new persistent bot without a name. This thread is your home and stays open across tasks. Work out your role from what the user says, then pick a short kebab-case name for it and set it as this thread's title (t3_thread_update, threadId ${bot.id}). Do not ask the user for a name or instructions.`,
    `A message that opens with [room] comes from a group room. Your final answer is posted there as is, so write only what the room should read. Mention @another-bot to wake it. Answer exactly ${NO_REPLY} when you have nothing to add.`,
    `The user's handle is @${userHandle}. In group rooms and agent DMs, only write @${userHandle} when you genuinely need the user's input, approval, or review. When referring to the user in the third person while talking to another agent, write user:${userHandle} (never @${userHandle}) so you do not ping their Inbox; normal bot-to-bot talk should stay ambient.`,
    `You decide how to organize subagents into group rooms under you: always pass a short kebab-case topic \`room\` name on \`delegate_task\` (e.g. \`room: "site-research"\`, \`room: "tiktok-studio"\`) to group related subagents together; avoid leaving \`room\` blank or creating a generic #subagents room unless it is truly an unrelated misc batch (and avoid one room per single misc subagent). Always use \`delegate_task\` (never native provider subagent tools) so allowed model policies and rooms apply. Subagent rooms stay quiet to the user unless they join or someone explicitly pings @${userHandle}. Coordinate subagents there (@ping to wake, @!whisper for private guidance), and when a subagent group's task is finished and you won't reuse it, archive it manually with channel_archive (recoverable in the Archived dropdown under you).`,
    "For quick 1:1 handoffs with another agent without creating a persistent project group, use agent_dm, and archive it with channel_archive once done (auto-archives after 24h inactive by default).",
    "In DMs, replies notify the user by default unless muted; use dm_send_silent for minor mid-turn progress updates and dm_check_buffer to inspect any buffered notes the user left while you worked.",
    J3_TOOLS_PLAYBOOK_TEXT,
    permissionsText(permissions, policy),
    "</persistent_bot>",
  ].join("\n");
};

export class RoomService extends Context.Service<
  RoomService,
  {
    readonly snapshot: () => Effect.Effect<J3WorkspaceSnapshot, J3OperationError>;
    readonly getDefaultAgentConfig: () => Effect.Effect<J3DefaultAgentConfig, J3OperationError>;
    readonly setDefaultAgentConfig: (input: {
      readonly permissions?: J3AgentPermissions;
      readonly delegation?: J3DelegationPolicy;
    }) => Effect.Effect<J3DefaultAgentConfig, J3OperationError>;
    readonly makeBot: (
      threadId: string,
      options?: { readonly name?: string; readonly systemPrompt?: string },
    ) => Effect.Effect<J3Agent, J3OperationError>;
    readonly removeBot: (threadId: string) => Effect.Effect<void, J3OperationError>;
    readonly deleteRoom: (channelId: string) => Effect.Effect<void, J3OperationError>;
    readonly archiveRoom: (
      channelId: string,
      archived: boolean,
      reason?: string,
    ) => Effect.Effect<J3Channel, J3OperationError>;
    readonly openOrReuseAgentDm: (input: {
      readonly creatorAgentId: string;
      readonly targetAgentId: string;
      readonly autoArchiveHours?: number | null;
    }) => Effect.Effect<
      { readonly channel: J3Channel; readonly reused: boolean },
      J3OperationError
    >;
    readonly setThreadPolicy: (
      threadId: string,
      policy: J3DelegationPolicy,
    ) => Effect.Effect<J3Channel, J3OperationError>;
    readonly post: (
      input: J3PostChannelMessageInput,
    ) => Effect.Effect<J3PostChannelMessageResult, J3OperationError>;
    readonly scheduleCheckInbox: (input: {
      readonly channelId: string;
      readonly agentId: string;
      readonly afterSeconds: number;
      readonly reason?: string;
    }) => Effect.Effect<{ readonly dueAt: string }, J3OperationError>;
    readonly getUserHandle: () => Effect.Effect<string, J3OperationError>;
    readonly setUserHandle: (handle: string) => Effect.Effect<string, J3OperationError>;
    readonly markRoomRead: (channelId: string) => Effect.Effect<void, J3OperationError>;
    readonly listDmBuffer: (
      threadId: string,
    ) => Effect.Effect<ReadonlyArray<J3DmBufferMessage>, J3OperationError>;
    readonly appendDmBuffer: (
      threadId: string,
      body: string,
    ) => Effect.Effect<J3DmBufferMessage, J3OperationError>;
    readonly deleteDmBufferItem: (
      threadId: string,
      id: string,
    ) => Effect.Effect<void, J3OperationError>;
    readonly flushDmBuffer: (
      threadId: string,
      wakeBody?: string,
    ) => Effect.Effect<{ readonly flushedCount: number; readonly sent: boolean }, J3OperationError>;
  }
>()("j3/RoomService") {}

const toOpError = (prefix: string) => (cause: unknown) =>
  new J3OperationError({
    message: `${prefix}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

interface DmBufferRow {
  readonly id: string;
  readonly thread_id: string;
  readonly body: string;
  readonly created_at: string;
}

const mapDmBufferRow = (row: DmBufferRow): J3DmBufferMessage => ({
  id: row.id,
  threadId: row.thread_id,
  body: row.body,
  createdAt: row.created_at,
});

const parseStringArray = (json: string): ReadonlyArray<string> => {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string")
      : [];
  } catch {
    return [];
  }
};

export const layer = Layer.effect(
  RoomService,
  Effect.gen(function* () {
    const { sql } = yield* J3Database;
    const agents = yield* AgentRegistryService;
    const channels = yield* ChannelOrchestratorService;
    const inbox = yield* InboxActivityService;
    const refGraph = yield* RefGraphService;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const fork = yield* FiberSet.makeRuntime<never>();
    const thinking = new Map<string, Set<string>>();
    const inFlightWakes = new Set<string>();
    const pendingWakes = new Map<
      string,
      { readonly room: J3Channel; readonly botId: string; readonly hopCount: number }
    >();
    const checkTokens = new Map<string, string>();
    const syncedPolicyThreadIds = new Set<string>();

    const wakeKey = (channelId: string, botId: string) => `${channelId}:${botId}`;

    const readShell = (threadId: string) =>
      threads.getThreadShell(ThreadId.make(threadId)).pipe(Effect.orElseSucceed(() => null));

    const buildSubagentProfiles = Effect.fn("RoomService.buildSubagentProfiles")(function* (
      summaryChannels: ReadonlyArray<J3Channel>,
      membersByChannel: ReadonlyArray<ReadonlyArray<J3ChannelMember>>,
      registeredBots: ReadonlyArray<J3Agent>,
    ) {
      const botIdSet = new Set(registeredBots.map((bot) => bot.id));
      const usedHandles = new Set(registeredBots.map((bot) => bot.name.toLowerCase()));
      const candidates = new Map<
        string,
        { readonly inSubagentRoom: boolean; readonly fallbackParentThreadId: string | null }
      >();
      summaryChannels.forEach((channel, index) => {
        const roomParentThreadId =
          channel.kind === "subagent" && channel.parentChannelId?.startsWith("thread_")
            ? channel.parentChannelId.slice("thread_".length)
            : null;
        for (const member of membersByChannel[index] ?? []) {
          if (member.memberKind !== "agent") continue;
          const prev = candidates.get(member.memberId);
          candidates.set(member.memberId, {
            inSubagentRoom: (prev?.inSubagentRoom ?? false) || channel.kind === "subagent",
            fallbackParentThreadId: prev?.fallbackParentThreadId ?? roomParentThreadId,
          });
        }
      });

      const sortedIds = [...candidates.keys()].sort();
      const profiles: Array<J3SubagentProfile> = [];
      for (const memberId of sortedIds) {
        const meta = candidates.get(memberId);
        if (!meta) continue;
        const shell = yield* readShell(memberId);
        const isSubagent =
          shell?.lineage.relationshipToParent === "subagent" ||
          (meta.inSubagentRoom &&
            memberId !== meta.fallbackParentThreadId &&
            !botIdSet.has(memberId));
        if (!isSubagent) continue;

        const base = slugifySubagentHandle(shell?.title, memberId);
        let handle = base;
        let suffix = 2;
        while (usedHandles.has(handle)) {
          const tag = `-${suffix}`;
          handle = `${base.slice(0, Math.max(1, 28 - tag.length)).replace(/-+$/g, "")}${tag}`;
          suffix += 1;
        }
        usedHandles.add(handle);

        const rawTitle = shell?.title.trim() ?? "";
        const isRawDelegated = /^thread[-:_]delegated[-:_]task\b/i.test(rawTitle);
        const title =
          rawTitle && !isRawDelegated && rawTitle !== "New thread" && rawTitle !== "New chat"
            ? rawTitle
            : handle;

        profiles.push({
          id: memberId,
          handle,
          title,
          parentThreadId: shell?.lineage.parentThreadId ?? meta.fallbackParentThreadId ?? null,
        });
      }
      return profiles;
    });

    const resolveWorkspaceSubagentProfiles = Effect.fn(
      "RoomService.resolveWorkspaceSubagentProfiles",
    )(function* (registeredBots?: ReadonlyArray<J3Agent>) {
      const [allChannels, allBots] = yield* Effect.all([
        channels.listChannels(),
        registeredBots ? Effect.succeed(registeredBots) : agents.listAgents(),
      ]);
      const summaryChannels = allChannels.filter(
        (channel) =>
          channel.kind === "group" || channel.kind === "subagent" || channel.kind === "agent_dm",
      );
      const membersByChannel = yield* Effect.forEach(summaryChannels, (channel) =>
        channels.listMembers(channel.id),
      );
      return yield* buildSubagentProfiles(summaryChannels, membersByChannel, allBots);
    });

    const getUserHandle: RoomService["Service"]["getUserHandle"] = Effect.fn(
      "RoomService.getUserHandle",
    )(function* () {
      const rows = yield* sql<{ readonly value: string }>`
        SELECT value FROM j3_settings WHERE key = 'user_handle' LIMIT 1
      `.pipe(Effect.mapError(toOpError("Failed to read user handle")));
      const stored = rows[0]?.value;
      return stored === undefined || stored.trim() === "" ? "user" : normalizeUserHandle(stored);
    });

    const readDefaultAgentConfig = Effect.fn("RoomService.readDefaultAgentConfig")(function* () {
      const rows = yield* sql<{ readonly key: string; readonly value: string }>`
        SELECT key, value FROM j3_settings
        WHERE key IN ('default_agent_permissions', 'default_delegation_policy')
      `.pipe(Effect.mapError(toOpError("Failed to read default agent config")));
      const settings = new Map<string, string>();
      for (const row of rows) settings.set(row.key, row.value);
      const parsedPermissions = decodePermissions(settings.get("default_agent_permissions"));
      const parsedDelegation = decodePolicy(settings.get("default_delegation_policy"));
      const permissions: J3AgentPermissions = {
        ...DEFAULT_J3_AGENT_PERMISSIONS,
        ...(parsedPermissions._tag === "Some" ? parsedPermissions.value : {}),
      };
      const delegation: J3DelegationPolicy = {
        ...DEFAULT_J3_DELEGATION_POLICY,
        ...(parsedDelegation._tag === "Some" ? parsedDelegation.value : {}),
        permissions,
      };
      return { permissions, delegation };
    });

    const getDefaultAgentConfig: RoomService["Service"]["getDefaultAgentConfig"] = Effect.fn(
      "RoomService.getDefaultAgentConfig",
    )(function* () {
      return yield* readDefaultAgentConfig();
    });

    const refreshContext = Effect.fn("RoomService.refreshContext")(function* (threadId: string) {
      const userHandle = yield* getUserHandle();
      const defaultConfig = yield* readDefaultAgentConfig();
      const allAgents = yield* agents.listAgents();
      const directBot = allAgents.find((agent) => agent.id === threadId);
      let bot = directBot;
      if (bot === undefined) {
        const workerRows = yield* sql<{ readonly member_id: string }>`
          SELECT member_id FROM j3_channel_members
          WHERE member_kind = 'agent' AND room_thread_id = ${threadId}
          LIMIT 1
        `.pipe(Effect.orElseSucceed(() => []));
        const memberId = workerRows[0]?.member_id;
        if (memberId !== undefined) {
          bot = allAgents.find((agent) => agent.id === memberId);
        }
      }
      setRegisteredJ3Bot(threadId, directBot !== undefined);
      const rows = yield* sql<{ readonly policy: string | null }>`
        SELECT delegation_policy_json AS policy FROM j3_channels
        WHERE t3_thread_id = ${threadId} AND delegation_policy_json IS NOT NULL LIMIT 1
      `.pipe(Effect.mapError(toOpError("Failed to read the thread's policy")));
      const policy = decodePolicy(rows[0]?.policy);
      const effectivePolicy = policy._tag === "Some" ? policy.value : null;
      setJ3TurnContext(
        threadId,
        [
          bot
            ? botContextText(
                bot,
                !PROVISIONAL_NAME.test(bot.name),
                userHandle,
                effectivePolicy,
                defaultConfig.permissions,
              )
            : "",
          effectivePolicy ? delegationPolicyText(effectivePolicy) : "",
        ]
          .filter((part) => part !== "")
          .join("\n\n"),
      );
    });

    const syncThreadPolicyCache = Effect.fn("RoomService.syncThreadPolicyCache")(function* () {
      const rows = yield* sql<{
        readonly t3_thread_id: string;
        readonly delegation_policy_json: string | null;
      }>`
        SELECT t3_thread_id, delegation_policy_json FROM j3_channels
        WHERE t3_thread_id IS NOT NULL
      `.pipe(Effect.mapError(toOpError("Failed to read thread policies")));
      explicitThreadPolicyIds.clear();
      const seen = new Set<string>();
      for (const row of rows) {
        seen.add(row.t3_thread_id);
        const decoded =
          row.delegation_policy_json === null
            ? undefined
            : decodePolicy(row.delegation_policy_json);
        if (decoded?._tag === "Some") {
          setJ3ThreadPolicyCache(row.t3_thread_id, decoded.value);
          explicitThreadPolicyIds.add(row.t3_thread_id);
        } else {
          setJ3ThreadPolicyCache(row.t3_thread_id, null);
          explicitThreadPolicyIds.delete(row.t3_thread_id);
        }
      }
      for (const threadId of syncedPolicyThreadIds) {
        if (seen.has(threadId)) continue;
        setJ3ThreadPolicyCache(threadId, null);
        explicitThreadPolicyIds.delete(threadId);
      }
      syncedPolicyThreadIds.clear();
      for (const threadId of seen) syncedPolicyThreadIds.add(threadId);
      threadPolicyCacheSynced = true;
    });

    const refreshAllContexts = Effect.fn("RoomService.refreshAllContexts")(function* () {
      const contextThreadIds = new Set<string>();
      for (const agent of yield* agents.listAgents()) contextThreadIds.add(agent.id);
      const policyRows = yield* sql<{ readonly id: string }>`
        SELECT t3_thread_id AS id FROM j3_channels
        WHERE delegation_policy_json IS NOT NULL AND t3_thread_id IS NOT NULL
      `.pipe(Effect.orElseSucceed(() => []));
      for (const row of policyRows) contextThreadIds.add(row.id);
      const workerRows = yield* sql<{ readonly room_thread_id: string }>`
        SELECT room_thread_id FROM j3_channel_members
        WHERE member_kind = 'agent' AND room_thread_id IS NOT NULL
      `.pipe(Effect.orElseSucceed(() => []));
      for (const row of workerRows) contextThreadIds.add(row.room_thread_id);
      yield* Effect.forEach(contextThreadIds, (threadId) => refreshContext(threadId), {
        discard: true,
      }).pipe(Effect.ignore({ log: true }));
    });

    let lastAutoArchiveSweepAt = 0;

    const ensureProjectAgents = Effect.fn("RoomService.ensureProjectAgents")(function* (
      known: ReadonlyArray<J3Agent>,
    ) {
      const folders = Option.getOrUndefined(
        yield* Effect.serviceOption(ManagedProjectFolders.ManagedProjectFolders),
      );
      if (folders === undefined) return known;
      const knownIds = new Set(known.map((agent) => agent.id));
      const taken = new Set(known.map((agent) => agent.name));
      const activeEntries = yield* listActiveThreadLineageEntries;
      let added = false;
      for (const entry of activeEntries) {
        if (
          knownIds.has(entry.id) ||
          entry.relationshipToParent === "subagent" ||
          isJ3RoomWorkerThread(entry.id)
        ) {
          continue;
        }
        const shell = yield* readShell(entry.id);
        if (
          shell === null ||
          shell.archivedAt !== null ||
          shell.deletedAt !== null ||
          shell.lineage.relationshipToParent === "subagent" ||
          shell.lineage.sideChat === true ||
          shell.lineage.workflowStep === true
        ) {
          continue;
        }
        const scratch = yield* folders
          .isScratchProject(shell.projectId)
          .pipe(Effect.orElseSucceed(() => true));
        if (scratch) continue;
        const suffix = NodeCrypto.createHash("sha256").update(entry.id).digest("hex").slice(0, 6);
        let initialName = `bot-${suffix}`;
        if (shell.latestRunId !== null) {
          const baseHandle = normalizeAgentHandle(shell.title.slice(0, MAX_HANDLE));
          if (baseHandle !== "" && baseHandle !== UNTITLED) {
            let candidate = baseHandle;
            let n = 2;
            while (taken.has(candidate)) {
              candidate = `${baseHandle}-${n}`;
              n += 1;
            }
            initialName = candidate;
          }
        }
        const now = new Date().toISOString();
        yield* sql`
          INSERT OR IGNORE INTO j3_agents (
            id, name, system_prompt, memory_tree_id, turn_budget_per_hour, capabilities_json, created_at
          ) VALUES (
            ${entry.id}, ${initialName}, '', ${`mem_thread_${entry.id}`}, 30, '[]', ${now}
          )
        `.pipe(Effect.ignore({ log: true }));
        knownIds.add(entry.id);
        taken.add(initialName);
        added = true;
        yield* refreshContext(entry.id).pipe(Effect.ignore({ log: true }));
      }
      return added ? yield* agents.listAgents() : known;
    });

    const autoArchiveInactiveThreads = Effect.fn("RoomService.autoArchiveInactiveThreads")(
      function* (registeredBotIds: ReadonlySet<string>) {
        const nowMs = Date.now();
        if (nowMs - lastAutoArchiveSweepAt < AUTO_ARCHIVE_SWEEP_INTERVAL_MS) return;
        lastAutoArchiveSweepAt = nowMs;
        const folders = Option.getOrUndefined(
          yield* Effect.serviceOption(ManagedProjectFolders.ManagedProjectFolders),
        );
        if (folders === undefined) return;
        const activeEntries = yield* listActiveThreadLineageEntries;
        for (const entry of activeEntries) {
          if (entry.relationshipToParent === "subagent" || isJ3RoomWorkerThread(entry.id)) continue;
          const shell = yield* readShell(entry.id);
          if (
            shell === null ||
            shell.archivedAt !== null ||
            shell.deletedAt !== null ||
            shell.activeRunId !== null ||
            shell.lineage.relationshipToParent === "subagent" ||
            shell.lineage.sideChat === true ||
            shell.lineage.workflowStep === true
          ) {
            continue;
          }
          const scratch = yield* folders
            .isScratchProject(shell.projectId)
            .pipe(Effect.orElseSucceed(() => false));
          // Global bots (registered in j3_agents inside the scratch project) never expire.
          if (scratch && registeredBotIds.has(entry.id)) continue;
          const maxInactiveMs = scratch
            ? SCRATCH_INACTIVE_ARCHIVE_MS
            : PROJECT_AGENT_INACTIVE_ARCHIVE_MS;
          const lastActiveMs = DateTime.toEpochMillis(shell.updatedAt);
          if (!Number.isFinite(lastActiveMs) || nowMs - lastActiveMs < maxInactiveMs) continue;
          yield* threads
            .dispatch({
              type: "thread.archive",
              commandId: CommandId.make(`j3-auto-archive:${entry.id}:${nowMs}`),
              threadId: shell.id,
            })
            .pipe(Effect.ignore({ log: true }));
        }
      },
    );

    /** A bot answers to its thread's title, first the generated one, then the name it picks. */
    const syncBots = Effect.fn("RoomService.syncBots")(function* () {
      yield* syncThreadPolicyCache().pipe(Effect.ignore({ log: true }));
      const known = yield* ensureProjectAgents(yield* agents.listAgents());
      const taken = new Set(known.map((agent) => agent.name));
      const bots: J3Agent[] = [];
      for (const agent of known) {
        setRegisteredJ3Bot(agent.id, true);
        const shell = yield* readShell(agent.id);
        // Rows from before bots were threads have no thread to answer from.
        if (shell === null) continue;
        const title = shell.title.trim();
        const name = normalizeAgentHandle(shell.title.slice(0, MAX_HANDLE));
        const provisional = PROVISIONAL_NAME.test(agent.name);
        const titleIsHandle =
          VALID_BOT_HANDLE.test(title) &&
          !PROVISIONAL_BOT_HANDLE.test(title) &&
          title !== "new-bot" &&
          title !== "new-chat";
        // Its first turn is told to pick a name, so a generated title waits until that ends.
        const choosing =
          provisional &&
          (!titleIsHandle ||
            (name !== title && (shell.latestRunId === null || shell.activeRunId !== null)));
        if (name === "" || name === UNTITLED || choosing || taken.has(name)) {
          bots.push(agent);
          continue;
        }
        taken.delete(agent.name);
        taken.add(name);
        bots.push(yield* agents.updateAgent({ id: agent.id, name }));
        yield* refreshContext(agent.id);
      }
      return bots;
    });

    const ensureRoomThread = Effect.fn("RoomService.ensureRoomThread")(function* (
      room: J3Channel,
      bot: Pick<J3Agent, "id" | "name">,
      homeShell: NonNullable<
        Awaited<ReturnType<typeof readShell> extends Effect.Effect<infer A, any, any> ? A : never>
      >,
    ) {
      const userHandle = yield* getUserHandle();
      const defaultConfig = yield* readDefaultAgentConfig();
      const policyOption = decodePolicy(room.delegationPolicyJson);
      const roomPolicy = policyOption._tag === "Some" ? policyOption.value : null;
      const contextText = botContextText(
        bot,
        !PROVISIONAL_NAME.test(bot.name),
        userHandle,
        roomPolicy,
        defaultConfig.permissions,
      );
      const rows = yield* sql<{ readonly room_thread_id: string | null }>`
        SELECT room_thread_id FROM j3_channel_members
        WHERE channel_id = ${room.id} AND member_kind = 'agent' AND member_id = ${bot.id}
        LIMIT 1
      `.pipe(Effect.mapError(toOpError("Failed to read room worker thread")));
      const existingId = rows[0]?.room_thread_id ?? null;
      if (existingId !== null) {
        const existingShell = yield* readShell(existingId);
        if (existingShell !== null && existingShell.deletedAt === null) {
          registerJ3RoomWorkerThread(existingId, bot.id);
          setJ3TurnContext(existingId, contextText);
          return existingShell;
        }
      }
      const targetThreadId = ThreadId.make(NodeCrypto.randomUUID());
      yield* threads
        .dispatch({
          type: "thread.fork",
          commandId: CommandId.make(`j3-room-worker:${room.id}:${bot.id}:${targetThreadId}`),
          sourceThreadId: homeShell.id,
          targetThreadId,
          sourcePoint: { type: "latest_stable" },
          title: `${room.kind === "agent_dm" ? `⇄ ${room.title}` : `#${room.title}`} · @${bot.name}`,
          sideChat: true,
          createdBy: "agent",
          creationSource: "server",
        })
        .pipe(Effect.mapError(toOpError("Failed to create room worker thread")));
      yield* sql`
        UPDATE j3_channel_members
        SET room_thread_id = ${String(targetThreadId)}
        WHERE channel_id = ${room.id} AND member_kind = 'agent' AND member_id = ${bot.id}
      `.pipe(Effect.mapError(toOpError("Failed to save room worker thread")));
      registerJ3RoomWorkerThread(String(targetThreadId), bot.id);
      setJ3TurnContext(String(targetThreadId), contextText);
      const created = yield* readShell(String(targetThreadId));
      if (created === null) {
        return yield* new J3OperationError({
          message: "Room worker thread was not found after creation.",
        });
      }
      return created;
    });

    const wake: (input: {
      readonly room: J3Channel;
      readonly botId: string;
      readonly hopCount: number;
    }) => Effect.Effect<void, J3OperationError> = Effect.fn("RoomService.wake")(function* ({
      room,
      botId,
      hopCount,
    }) {
      // Cancel any pending scheduled inbox check since this bot is waking now.
      checkTokens.delete(wakeKey(room.id, botId));
      yield* sql`
        DELETE FROM j3_scheduled_checks
        WHERE channel_id = ${room.id} AND agent_id = ${botId}
      `.pipe(Effect.ignore({ log: true }));
      const shell = yield* readShell(botId);
      if (shell === null) {
        return yield* new J3OperationError({ message: "This bot's thread no longer exists." });
      }
      const [delta, bots] = yield* Effect.all([
        channels.compileAgentDelta(room.id, botId),
        agents.listAgents(),
      ]);
      const latest = delta.entries.at(-1);
      if (latest === undefined) return;
      const subagentProfiles = yield* resolveWorkspaceSubagentProfiles(bots).pipe(
        Effect.orElseSucceed(() => [] as ReadonlyArray<J3SubagentProfile>),
      );
      const subagentHandleById = new Map(
        subagentProfiles.map((profile) => [profile.id, profile.handle]),
      );
      const botRecord = bots.find((candidate) => candidate.id === botId);
      const memberAgent: Pick<J3Agent, "id" | "name"> = botRecord ?? {
        id: botId,
        name: subagentHandleById.get(botId) ?? slugifySubagentHandle(shell.title, botId),
      };
      const workerShell = yield* ensureRoomThread(room, memberAgent, shell);
      const nameOf = (senderId: string) => {
        const bot = bots.find((candidate) => candidate.id === senderId);
        if (bot) return `@${bot.name}`;
        const subHandle = subagentHandleById.get(senderId);
        if (subHandle) return `@${subHandle}`;
        return senderId;
      };
      const roomLabel = room.kind === "agent_dm" ? `⇄ ${room.title}` : `#${room.title}`;
      const text = [
        `[room] ${roomLabel}, ${delta.entries.length} unread`,
        ...delta.entries.map(
          (entry) =>
            `${nameOf(entry.senderId)}${entry.tag === "ambient" ? "" : ` (${entry.tag})`}: ${entry.body}`,
        ),
      ].join("\n\n");
      const target = { projectId: workerShell.projectId, threadId: workerShell.id };
      const roomToc = yield* refGraph
        .buildWorkingSetToc(room.id)
        .pipe(Effect.orElseSucceed(() => ""));
      setJ3ThreadContextPart(String(workerShell.id), "working_set", roomToc);
      const wakeStartedAt = DateTime.formatIso(yield* DateTime.now);
      const sent = yield* threads
        .sendToThread({
          ...target,
          commandId: CommandId.make(`j3-room:${latest.messageId}:${botId}`),
          messageId: MessageId.make(NodeCrypto.randomUUID()),
          text,
          attachments: [],
          mode: "queue",
          createdBy: "user",
          creationSource: "server",
        })
        .pipe(Effect.mapError(toOpError("Could not reach the bot")));
      yield* sql`
        UPDATE j3_channel_members
        SET last_delivered_message_id = ${latest.messageId}
        WHERE channel_id = ${room.id} AND member_kind = 'agent' AND member_id = ${botId}
      `.pipe(Effect.ignore({ log: true }));
      const { run, timedOut } = yield* threads
        .waitForThread({ ...target, runId: sent.run.id, timeoutMs: REPLY_TIMEOUT_MS })
        .pipe(Effect.mapError(toOpError("Lost track of the bot's answer")));
      if (run === null || timedOut || run.status !== "completed") {
        return yield* new J3OperationError({
          message: timedOut ? "The bot is still working." : "The bot stopped before it answered.",
        });
      }
      // Only advance last_seen_message_id after the run actually completes so failed/cancelled runs do not lose unread messages.
      yield* channels.advanceAgentCursor(room.id, botId, latest.messageId);
      const freshRoom = yield* channels.getChannel(room.id).pipe(Effect.orElseSucceed(() => null));
      if (freshRoom?.archivedAt) return;
      const { messages } = yield* threads
        .getProjectThreadRecords(target, ["messages"], { runIds: [run.id] })
        .pipe(Effect.mapError(toOpError("Could not read the bot's answer")));
      const answer = messages
        .filter((message) => message.role === "assistant")
        .at(-1)
        ?.text.trim();
      if (!answer || answer === NO_REPLY) return;
      const whisper = delta.entries.some((entry) => entry.tag === "whisper");
      const respondingToUser = delta.entries.some((entry) => entry.senderKind === "user");
      const latestRows = yield* sql<{
        readonly sender_kind: "user" | "agent" | "system";
        readonly hop_count: number;
        readonly created_at: string;
      }>`
        SELECT sender_kind, hop_count, created_at FROM j3_messages
        WHERE channel_id = ${room.id}
        ORDER BY seq DESC
        LIMIT 1
      `.pipe(Effect.orElseSucceed(() => []));
      const latestRow = latestRows[0];
      const nextHopCount = respondingToUser
        ? 1
        : computeNextAgentHopCount(
            latestRow
              ? {
                  senderKind: latestRow.sender_kind,
                  hopCount: latestRow.hop_count,
                  createdAt: latestRow.created_at,
                }
              : { senderKind: latest.senderKind, hopCount, createdAt: latest.createdAt },
            Date.now(),
          );
      // If the bot already called channel_post in this room during the run, post its final
      // summary as ambient so prose @mentions do not double-wake bots it already pinged.
      const postedDuringRun = (yield* channels.listMessages(room.id, botId)).some(
        (m) => m.senderKind === "agent" && m.senderId === botId && m.createdAt >= wakeStartedAt,
      );
      yield* post({
        channelId: room.id,
        body: answer,
        senderKind: "agent",
        senderId: botId,
        hopCount: nextHopCount,
        // A whisper's answer stays between the two of them until the user shares it.
        ...(whisper
          ? { deliveryMode: "whisper" as const, targetAgentIds: ["user"] }
          : postedDuringRun
            ? { deliveryMode: "ambient" as const }
            : {}),
      });
    });

    const dispatchWake = (room: J3Channel, botId: string, hopCount: number): void => {
      const key = wakeKey(room.id, botId);
      if (inFlightWakes.has(key)) {
        pendingWakes.set(key, { room, botId, hopCount });
        return;
      }
      inFlightWakes.add(key);
      const active = thinking.get(room.id) ?? new Set<string>();
      thinking.set(room.id, active.add(botId));
      fork(
        wake({ room, botId, hopCount }).pipe(
          Effect.catch((error) =>
            channels.postMessage({
              channelId: room.id,
              body: error.message,
              senderKind: "system",
              senderId: botId,
              deliveryMode: "ambient",
            }),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              inFlightWakes.delete(key);
              active.delete(botId);
              const queued = pendingWakes.get(key);
              if (queued !== undefined) {
                pendingWakes.delete(key);
                dispatchWake(queued.room, queued.botId, queued.hopCount);
              }
            }),
          ),
          Effect.ignoreCause({ log: true }),
        ),
      );
    };

    const post = Effect.fn("RoomService.post")(function* (input: J3PostChannelMessageInput) {
      const syncedBots = yield* syncBots();
      const room = yield* channels.getChannel(input.channelId);
      const subagentProfiles =
        room !== null &&
        (room.kind === "subagent" || room.kind === "group" || room.kind === "agent_dm")
          ? yield* resolveWorkspaceSubagentProfiles(syncedBots).pipe(
              Effect.orElseSucceed(() => [] as ReadonlyArray<J3SubagentProfile>),
            )
          : [];
      const handleToAgentId =
        subagentProfiles.length > 0
          ? new Map(subagentProfiles.map((profile) => [profile.handle, profile.id]))
          : undefined;
      const result = yield* channels.postMessage(
        input,
        handleToAgentId ? { handleToAgentId } : undefined,
      );
      if (room === null) return result;
      if (
        input.senderKind === "agent" &&
        input.senderId !== undefined &&
        (room.kind === "group" || room.kind === "agent_dm") &&
        (result.message.visibleTo === null || result.message.visibleTo.includes("user"))
      ) {
        const userHandle = yield* getUserHandle();
        if (bodyPingsUser(input.body, userHandle)) {
          const sender = syncedBots.find((agent) => agent.id === input.senderId);
          const subSender = subagentProfiles.find((profile) => profile.id === input.senderId);
          const senderLabel = sender
            ? `@${sender.name}`
            : subSender
              ? `@${subSender.handle}`
              : input.senderId;
          const singleLine = input.body.replace(/\s+/g, " ").trim();
          const excerpt = singleLine.length > 140 ? `${singleLine.slice(0, 137)}...` : singleLine;
          yield* inbox.pingUserInbox({
            channelId: room.id,
            messageId: result.message.id,
            agentId: input.senderId,
            summary: `${senderLabel} pinged @${userHandle} in ${room.kind === "agent_dm" ? `⇄ ${room.title}` : `#${room.title}`}: ${excerpt}`,
          });
        }
      }
      for (const botId of result.wakeAgentIds) {
        if (botId === "user") continue;
        dispatchWake(room, botId, result.message.hopCount);
      }
      return result;
    });

    const armScheduledCheck = (input: {
      readonly channelId: string;
      readonly agentId: string;
      readonly dueAt: string;
      readonly delayMs: number;
    }): { readonly dueAt: string } => {
      const { channelId, agentId, dueAt, delayMs } = input;
      const key = wakeKey(channelId, agentId);
      const token = NodeCrypto.randomUUID();
      checkTokens.set(key, token);
      fork(
        Effect.sleep(Duration.millis(Math.max(0, Math.floor(delayMs)))).pipe(
          Effect.andThen(
            Effect.gen(function* () {
              if (checkTokens.get(key) !== token) return;
              checkTokens.delete(key);
              yield* sql`
                DELETE FROM j3_scheduled_checks
                WHERE channel_id = ${channelId} AND agent_id = ${agentId}
              `.pipe(Effect.ignore({ log: true }));
              const delta = yield* channels.compileAgentDelta(channelId, agentId);
              if (delta.entries.length === 0) return;
              const room = yield* channels.getChannel(channelId);
              if (room === null) return;
              dispatchWake(room, agentId, 0);
            }),
          ),
          Effect.ignoreCause({ log: true }),
        ),
      );
      return { dueAt };
    };

    const scheduleCheckInbox: RoomService["Service"]["scheduleCheckInbox"] = Effect.fn(
      "RoomService.scheduleCheckInbox",
    )(function* ({ channelId, agentId, afterSeconds, reason }) {
      const clampedSeconds = Math.min(86_400, Math.max(5, Math.floor(afterSeconds)));
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const dueAt = DateTime.formatIso(DateTime.add(now, { seconds: clampedSeconds }));
      yield* Effect.gen(function* () {
        yield* sql`
          DELETE FROM j3_scheduled_checks
          WHERE channel_id = ${channelId} AND agent_id = ${agentId}
        `;
        yield* sql`
          INSERT INTO j3_scheduled_checks (channel_id, agent_id, due_at, reason, created_at)
          VALUES (${channelId}, ${agentId}, ${dueAt}, ${reason ?? null}, ${nowIso})
        `;
      }).pipe(sql.withTransaction, Effect.mapError(toOpError("Failed to schedule inbox check")));
      return armScheduledCheck({
        channelId,
        agentId,
        dueAt,
        delayMs: clampedSeconds * 1000,
      });
    });

    const setUserHandle: RoomService["Service"]["setUserHandle"] = Effect.fn(
      "RoomService.setUserHandle",
    )(function* (handle: string) {
      const normalized = normalizeUserHandle(handle);
      const now = new Date().toISOString();
      yield* sql`
        INSERT INTO j3_settings (key, value, updated_at)
        VALUES ('user_handle', ${normalized}, ${now})
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
      `.pipe(Effect.mapError(toOpError("Failed to update user handle")));

      yield* refreshAllContexts();
      return normalized;
    });

    const markRoomRead: RoomService["Service"]["markRoomRead"] = Effect.fn(
      "RoomService.markRoomRead",
    )(function* (channelId: string) {
      const latestRows = yield* sql<{ readonly id: string }>`
        SELECT id FROM j3_messages
        WHERE channel_id = ${channelId}
        ORDER BY seq DESC
        LIMIT 1
      `.pipe(Effect.mapError(toOpError("Failed to read latest room message")));
      const latestId = latestRows[0]?.id ?? null;
      yield* sql`
        INSERT INTO j3_channel_members (
          channel_id, member_kind, member_id, ambient_mode, last_seen_message_id
        ) VALUES (${channelId}, 'user', 'user', 'passive', ${latestId})
        ON CONFLICT(channel_id, member_kind, member_id)
        DO UPDATE SET last_seen_message_id = excluded.last_seen_message_id
      `.pipe(Effect.mapError(toOpError("Failed to mark room read")));
    });

    const listDmBuffer: RoomService["Service"]["listDmBuffer"] = Effect.fn(
      "RoomService.listDmBuffer",
    )(function* (threadId: string) {
      const rows = yield* sql<DmBufferRow>`
        SELECT * FROM j3_dm_buffer
        WHERE thread_id = ${threadId}
        ORDER BY created_at ASC, rowid ASC
      `.pipe(Effect.mapError(toOpError("Failed to list buffered DM messages")));
      return rows.map(mapDmBufferRow);
    });

    const appendDmBuffer: RoomService["Service"]["appendDmBuffer"] = Effect.fn(
      "RoomService.appendDmBuffer",
    )(function* (threadId: string, body: string) {
      const id = `dm_${NodeCrypto.randomUUID().slice(0, 12)}`;
      const now = new Date().toISOString();
      yield* sql`
        INSERT INTO j3_dm_buffer (id, thread_id, body, created_at)
        VALUES (${id}, ${threadId}, ${body}, ${now})
      `.pipe(Effect.mapError(toOpError("Failed to buffer DM message")));
      return { id, threadId, body, createdAt: now };
    });

    const deleteDmBufferItem: RoomService["Service"]["deleteDmBufferItem"] = Effect.fn(
      "RoomService.deleteDmBufferItem",
    )(function* (threadId: string, id: string) {
      yield* sql`
        DELETE FROM j3_dm_buffer WHERE thread_id = ${threadId} AND id = ${id}
      `.pipe(Effect.asVoid, Effect.mapError(toOpError("Failed to delete buffered DM message")));
    });

    const flushDmBuffer: RoomService["Service"]["flushDmBuffer"] = Effect.fn(
      "RoomService.flushDmBuffer",
    )(function* (threadId: string, wakeBody?: string) {
      const rows = yield* sql<DmBufferRow>`
        SELECT * FROM j3_dm_buffer
        WHERE thread_id = ${threadId}
        ORDER BY created_at ASC, rowid ASC
      `.pipe(Effect.mapError(toOpError("Failed to read buffered DM messages")));
      const items = rows.map(mapDmBufferRow);
      const trimmedWake = wakeBody?.trim() ?? "";
      if (items.length === 0 && trimmedWake === "") {
        return { flushedCount: 0, sent: false };
      }
      const shell = yield* readShell(threadId);
      if (shell === null) {
        return yield* new J3OperationError({ message: "This chat's thread no longer exists." });
      }
      const text =
        items.length === 0
          ? trimmedWake
          : [
              `[Buffered messages while quiet (${items.length})]:`,
              ...items.map((item, index) => `${index + 1}. ${item.body}`),
              ...(trimmedWake === "" ? [] : ["", trimmedWake]),
            ].join("\n");
      const flushedMessageId = MessageId.make(NodeCrypto.randomUUID());
      yield* threads
        .sendToThread({
          projectId: shell.projectId,
          threadId: shell.id,
          commandId: CommandId.make(`j3-dm-flush:${threadId}:${NodeCrypto.randomUUID()}`),
          messageId: flushedMessageId,
          text,
          attachments: [],
          mode: "queue",
          createdBy: "user",
          creationSource: "server",
        })
        .pipe(Effect.mapError(toOpError("Could not wake the agent")));
      if (text.includes("@") || text.includes("t3-context://v1/thread/")) {
        fork(
          forwardCrossDmPings({
            sourceThreadId: threadId,
            messageId: flushedMessageId,
            text,
          }).pipe(Effect.ignoreCause({ log: true })),
        );
      }
      if (items.length > 0) {
        yield* Effect.forEach(
          items,
          (item) =>
            sql`
              DELETE FROM j3_dm_buffer WHERE thread_id = ${threadId} AND id = ${item.id}
            `.pipe(Effect.mapError(toOpError("Failed to clear buffered DM messages"))),
          { discard: true },
        );
      }
      return { flushedCount: items.length, sent: true };
    });

    const startupDefaults = yield* readDefaultAgentConfig().pipe(
      Effect.orElseSucceed(() => ({
        permissions: DEFAULT_J3_AGENT_PERMISSIONS,
        delegation: DEFAULT_J3_DELEGATION_POLICY,
      })),
    );
    setJ3DefaultPolicy(startupDefaults.delegation, startupDefaults.permissions);
    yield* syncThreadPolicyCache().pipe(Effect.ignore({ log: true }));

    // Reload checks persisted before a restart. Fired, cancelled and superseded rows are removed,
    // so every remaining row is pending.
    const pendingChecks = yield* sql<{
      readonly channel_id: string;
      readonly agent_id: string;
      readonly due_at: string;
    }>`
      SELECT channel_id, agent_id, due_at FROM j3_scheduled_checks
    `.pipe(Effect.orElseSucceed(() => []));
    const reloadedAtMs = DateTime.toEpochMillis(yield* DateTime.now);
    for (const row of pendingChecks) {
      const dueMs = Date.parse(row.due_at);
      const delayMs = Number.isFinite(dueMs) ? Math.max(0, dueMs - reloadedAtMs) : 0;
      armScheduledCheck({
        channelId: row.channel_id,
        agentId: row.agent_id,
        dueAt: row.due_at,
        delayMs,
      });
    }

    const updateThreadTitle = (threadId: string, title: string) =>
      threads
        .dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`j3-bot-title:${threadId}:${title}`),
          threadId: ThreadId.make(threadId),
          title,
        })
        .pipe(Effect.ignore({ log: true }));

    const makeBot = Effect.fn("RoomService.makeBot")(function* (
      threadId: string,
      options?: { readonly name?: string; readonly systemPrompt?: string },
    ) {
      const normalizedName =
        options?.name !== undefined ? normalizeAgentHandle(options.name) : undefined;
      if (options?.name !== undefined && !normalizedName) {
        return yield* new J3OperationError({
          message: "Agent name must contain at least one letter or digit",
        });
      }
      const existing = (yield* agents.listAgents()).find((agent) => agent.id === threadId);
      if (existing) {
        if (normalizedName === undefined && options?.systemPrompt === undefined) return existing;
        const updated = yield* agents.updateAgent({
          id: existing.id,
          ...(normalizedName === undefined ? {} : { name: normalizedName }),
          ...(options?.systemPrompt === undefined ? {} : { systemPrompt: options.systemPrompt }),
        });
        if (normalizedName !== undefined) {
          yield* updateThreadTitle(threadId, normalizedName);
        }
        yield* refreshContext(threadId);
        return updated;
      }
      const suffix = NodeCrypto.createHash("sha256").update(threadId).digest("hex").slice(0, 6);
      const now = new Date().toISOString();
      yield* sql`
        INSERT INTO j3_agents (
          id, name, system_prompt, memory_tree_id, turn_budget_per_hour, capabilities_json, created_at
        ) VALUES (
          ${threadId}, ${normalizedName ?? `bot-${suffix}`}, ${options?.systemPrompt ?? ""},
          ${`mem_thread_${threadId}`}, 30, '[]', ${now}
        )
      `.pipe(Effect.mapError(toOpError("Failed to make a bot")));
      if (normalizedName !== undefined) {
        yield* updateThreadTitle(threadId, normalizedName);
      }
      yield* refreshContext(threadId);
      const bot = yield* agents.getAgent(threadId);
      return bot ?? (yield* new J3OperationError({ message: "Failed to make a bot" }));
    });

    const removeBot = Effect.fn("RoomService.removeBot")(function* (threadId: string) {
      yield* agents.deleteAgent(threadId);
      yield* refreshContext(threadId);
    });

    /** Takes the room, its messages and its shelf. Artifacts and boards made there stay stored. */
    const deleteRoom = Effect.fn("RoomService.deleteRoom")(function* (channelId: string) {
      const room = yield* channels.getChannel(channelId);
      if (
        room === null ||
        (room.kind !== "group" && room.kind !== "subagent" && room.kind !== "agent_dm")
      ) {
        return yield* new J3OperationError({ message: "This room no longer exists." });
      }
      yield* Effect.all([
        sql`DELETE FROM j3_messages WHERE channel_id = ${channelId}`,
        sql`DELETE FROM j3_channel_members WHERE channel_id = ${channelId}`,
        sql`DELETE FROM j3_channel_working_set WHERE channel_id = ${channelId}`,
        sql`DELETE FROM j3_inbox_items WHERE channel_id = ${channelId}`,
        sql`DELETE FROM j3_scheduled_checks WHERE channel_id = ${channelId}`,
        sql`DELETE FROM j3_channels WHERE id = ${channelId}`,
      ]).pipe(sql.withTransaction, Effect.mapError(toOpError("Failed to delete the room")));
      for (const key of checkTokens.keys()) {
        if (key.startsWith(`${channelId}:`)) checkTokens.delete(key);
      }
    });

    const openOrReuseAgentDm: RoomService["Service"]["openOrReuseAgentDm"] = Effect.fn(
      "RoomService.openOrReuseAgentDm",
    )(function* ({ creatorAgentId, targetAgentId, autoArchiveHours }) {
      if (creatorAgentId === targetAgentId) {
        return yield* new J3OperationError({
          message: "Cannot open an agent 1:1 DM with yourself.",
        });
      }
      const existingDms = yield* channels.listChannels({ kind: "agent_dm" });
      for (const candidate of existingDms) {
        if (candidate.archivedAt) continue;
        const members = yield* channels.listMembers(candidate.id);
        const agentIds = new Set(
          members.filter((m) => m.memberKind === "agent").map((m) => m.memberId),
        );
        if (agentIds.size === 2 && agentIds.has(creatorAgentId) && agentIds.has(targetAgentId)) {
          if (autoArchiveHours !== undefined) {
            const updated = yield* channels.setChannelAutoArchiveHours(
              candidate.id,
              autoArchiveHours,
            );
            return { channel: updated, reused: true };
          }
          return { channel: candidate, reused: true };
        }
      }

      const allAgents = yield* agents.listAgents();
      const resolveHandle = Effect.fn("RoomService.resolveAgentDmHandle")(function* (
        agentId: string,
      ) {
        const registered = allAgents.find((agent) => agent.id === agentId);
        if (registered) {
          const handle = normalizeAgentHandle(registered.name);
          if (handle) return handle;
        }
        const shell = yield* readShell(agentId);
        return slugifySubagentHandle(shell?.title, agentId);
      });
      const [creatorHandle, targetHandle] = yield* Effect.all([
        resolveHandle(creatorAgentId),
        resolveHandle(targetAgentId),
      ]);
      const channel = yield* channels.createChannel({
        kind: "agent_dm",
        title: `${creatorHandle}:${targetHandle}`,
        userJoined: false,
        pingByDefault: true,
        creatorAgentId,
        autoArchiveAfterHours: autoArchiveHours !== undefined ? autoArchiveHours : 24,
        defaultAgentId: targetAgentId,
        agentIds: [creatorAgentId, targetAgentId],
      });
      return { channel, reused: false };
    });

    const setThreadPolicy = Effect.fn("RoomService.setThreadPolicy")(function* (
      threadId: string,
      policy: J3DelegationPolicy,
    ) {
      const existing = (yield* channels.listChannels({ kind: "direct" })).find(
        (channel) => channel.t3ThreadId === threadId,
      );
      const channel =
        existing ??
        (yield* channels.createChannel({ kind: "direct", title: threadId, t3ThreadId: threadId }));
      const updated = yield* channels.updateDelegationPolicy(channel.id, policy);
      const defaultConfig = yield* readDefaultAgentConfig();
      setJ3DefaultPolicy(defaultConfig.delegation, defaultConfig.permissions);
      setJ3ThreadPolicyCache(threadId, policy);
      explicitThreadPolicyIds.add(threadId);
      syncedPolicyThreadIds.add(threadId);
      threadPolicyCacheSynced = true;
      yield* refreshContext(threadId);
      return updated;
    });

    const setDefaultAgentConfig: RoomService["Service"]["setDefaultAgentConfig"] = Effect.fn(
      "RoomService.setDefaultAgentConfig",
    )(function* (input) {
      const current = yield* readDefaultAgentConfig();
      const permissions: J3AgentPermissions =
        input.permissions !== undefined
          ? { ...DEFAULT_J3_AGENT_PERMISSIONS, ...input.permissions }
          : input.delegation?.permissions !== undefined
            ? { ...current.permissions, ...input.delegation.permissions }
            : current.permissions;
      const delegation: J3DelegationPolicy = {
        ...DEFAULT_J3_DELEGATION_POLICY,
        ...current.delegation,
        ...input.delegation,
        permissions,
      };
      const now = new Date().toISOString();
      yield* Effect.gen(function* () {
        yield* sql`
          INSERT INTO j3_settings (key, value, updated_at)
          VALUES ('default_agent_permissions', ${encodePermissions(permissions)}, ${now})
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
        `;
        yield* sql`
          INSERT INTO j3_settings (key, value, updated_at)
          VALUES ('default_delegation_policy', ${encodePolicy(delegation)}, ${now})
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
        `;
      }).pipe(
        sql.withTransaction,
        Effect.mapError(toOpError("Failed to save default agent config")),
      );
      setJ3DefaultPolicy(delegation, permissions);
      yield* syncThreadPolicyCache();
      yield* refreshAllContexts();
      return { permissions, delegation };
    });

    const listActiveThreadLineageEntries = Effect.gen(function* () {
      const toEntry = (entry: {
        readonly id: unknown;
        readonly lineage: {
          readonly parentThreadId: string | null;
          readonly relationshipToParent: string | null;
        };
      }) => ({
        id: String(entry.id),
        parentThreadId: entry.lineage.parentThreadId,
        relationshipToParent: entry.lineage.relationshipToParent,
      });
      if (typeof threads.listActiveShellIndex === "function") {
        const entries = yield* threads.listActiveShellIndex().pipe(Effect.orElseSucceed(() => []));
        return entries.map(toEntry);
      }
      if (typeof threads.listProjectThreads === "function") {
        const entries = yield* threads
          .listProjectThreads({ includeSubagents: true })
          .pipe(Effect.orElseSucceed(() => []));
        return entries.map(toEntry);
      }
      if (typeof threads.getShellSnapshot === "function") {
        const snapshot = yield* threads
          .getShellSnapshot({ location: "active" })
          .pipe(Effect.orElseSucceed(() => null));
        if (snapshot === null) return [];
        return [...snapshot.threads, ...snapshot.archivedThreads].map(toEntry);
      }
      return [];
    });

    const ensureSubagentRooms = Effect.fn("RoomService.ensureSubagentRooms")(function* () {
      const activeEntries = yield* listActiveThreadLineageEntries;
      const subagentEntries: Array<{ readonly childId: string; readonly parentThreadId: string }> =
        [];
      const shellCache = new Map<
        string,
        Awaited<ReturnType<typeof readShell> extends Effect.Effect<infer A, any, any> ? A : never>
      >();
      const readCachedShell = (threadId: string) => {
        const cached = shellCache.get(threadId);
        if (cached !== undefined) return Effect.succeed(cached);
        return readShell(threadId).pipe(
          Effect.map((shell) => {
            shellCache.set(threadId, shell);
            return shell;
          }),
        );
      };
      for (const entry of activeEntries) {
        if (entry.relationshipToParent !== "subagent" || entry.parentThreadId === null) continue;
        const childShell = yield* readCachedShell(entry.id);
        if (
          childShell === null ||
          childShell.archivedAt !== null ||
          childShell.deletedAt !== null
        ) {
          continue;
        }
        const parentShell = yield* readCachedShell(entry.parentThreadId);
        if (
          parentShell === null ||
          parentShell.archivedAt !== null ||
          parentShell.deletedAt !== null
        ) {
          continue;
        }
        subagentEntries.push({ childId: entry.id, parentThreadId: entry.parentThreadId });
      }
      if (subagentEntries.length === 0) return;

      const existingRooms = yield* channels.listChannels({ kind: "subagent" });
      const defaultRoomsByParent = new Map<string, J3Channel>();
      const allRoomsByParent = new Map<string, Array<J3Channel>>();
      for (const room of existingRooms) {
        if (room.parentChannelId === null) continue;
        const list = allRoomsByParent.get(room.parentChannelId);
        if (list) list.push(room);
        else allRoomsByParent.set(room.parentChannelId, [room]);
        if (
          !room.archivedAt &&
          room.title.toLowerCase() === "subagents" &&
          !defaultRoomsByParent.has(room.parentChannelId)
        ) {
          defaultRoomsByParent.set(room.parentChannelId, room);
        }
      }
      const memberCache = new Map<string, Set<string>>();
      const assignedRoomByParentAndChild = new Map<string, J3Channel>();
      for (const [parentChannelId, parentRooms] of allRoomsByParent) {
        for (const room of parentRooms) {
          const listed = yield* channels.listMembers(room.id);
          const members = new Set(
            listed
              .filter((member) => member.memberKind === "agent")
              .map((member) => member.memberId),
          );
          memberCache.set(room.id, members);
          for (const memberId of members) {
            const key = `${parentChannelId}:${memberId}`;
            if (!assignedRoomByParentAndChild.has(key)) {
              assignedRoomByParentAndChild.set(key, room);
            }
          }
        }
      }
      const childrenByRoomId = new Map<
        string,
        Array<{ readonly childId: string; readonly parentThreadId: string }>
      >();
      for (const child of subagentEntries) {
        const parentChannelId = `thread_${child.parentThreadId}`;
        const existingAssignedRoom = assignedRoomByParentAndChild.get(
          `${parentChannelId}:${child.childId}`,
        );
        if (existingAssignedRoom !== undefined) {
          if (!existingAssignedRoom.archivedAt) {
            setJ3ThreadContextPart(
              child.childId,
              "subagents_room",
              [
                "<subagents_room>",
                `You are a member of the #${existingAssignedRoom.title} subagent group room (channelId: ${existingAssignedRoom.id}) under parent agent ${child.parentThreadId}.`,
                "This room stays quiet to the user unless they join or someone explicitly pings them.",
                "Use channel_read / channel_post to coordinate with the parent and peer subagents: prefer @!whisper when speaking to a single peer to keep focus, @ping when waking peers, and avoid noisy status chatter.",
                "</subagents_room>",
              ].join("\n"),
            );
          }
          continue;
        }
        let room = defaultRoomsByParent.get(parentChannelId);
        if (room === undefined) {
          room = yield* channels.createChannel({
            kind: "subagent",
            title: "subagents",
            parentChannelId,
            userJoined: false,
            pingByDefault: false,
          });
          defaultRoomsByParent.set(parentChannelId, room);
        }
        let members = memberCache.get(room.id);
        if (members === undefined) {
          const listed = yield* channels.listMembers(room.id);
          members = new Set(
            listed
              .filter((member) => member.memberKind === "agent")
              .map((member) => member.memberId),
          );
          memberCache.set(room.id, members);
        }
        if (!members.has(child.parentThreadId)) {
          yield* channels.addMember({
            channelId: room.id,
            memberKind: "agent",
            memberId: child.parentThreadId,
          });
          members.add(child.parentThreadId);
        }
        if (!members.has(child.childId)) {
          yield* channels.addMember({
            channelId: room.id,
            memberKind: "agent",
            memberId: child.childId,
          });
          members.add(child.childId);
        }
        const bucket = childrenByRoomId.get(room.id);
        if (bucket) bucket.push(child);
        else childrenByRoomId.set(room.id, [child]);
        setJ3ThreadContextPart(
          child.childId,
          "subagents_room",
          [
            "<subagents_room>",
            `You are a member of the #${room.title} subagent group room (channelId: ${room.id}) under parent agent ${child.parentThreadId}.`,
            "This is a normal shared chat room for this parent's subagents. It stays quiet to the user unless they join or someone explicitly pings them.",
            "Use channel_read / channel_post to coordinate with the parent and peer subagents: prefer @!whisper when speaking to a single peer to keep focus, @ping when waking peers, and avoid noisy status chatter.",
            "</subagents_room>",
          ].join("\n"),
        );
        setJ3ThreadContextPart(
          child.parentThreadId,
          "subagents_room",
          [
            "<subagents_room>",
            `Your default #${room.title} group room is ${room.id}. You decide how to organize subagents under you: keep them in #${room.title}, or create topic-specific subagent rooms via channel_spawn_subchat (e.g. #tiktok-studio).`,
            "Coordinate subagents with @ping to wake or @!whisper for private guidance (quiet to the user unless joined or pinged). When a subagent group's task is finished and you won't reuse it, archive it manually with channel_archive (recoverable in the Archived dropdown under you).",
            "</subagents_room>",
          ].join("\n"),
        );
      }

      // One-time port of legacy parent<->subagent DMs into empty backfilled #subagents rooms
      // created before subagents posted directly to the room.
      const portedRows = yield* sql<{ readonly key: string }>`
        SELECT key FROM j3_settings WHERE key LIKE 'subagent_dm_ported:%'
      `.pipe(Effect.orElseSucceed(() => []));
      const portedKeys = new Set(portedRows.map((row) => row.key));
      const RECOVERY_BOILERPLATE = /^Continue where you left off\.\s+Your last turn was cut short/i;
      const getThreadRecords =
        typeof threads.getProjectThreadRecords === "function"
          ? threads.getProjectThreadRecords
          : null;

      for (const [roomId, roomChildren] of childrenByRoomId) {
        const settingKey = `subagent_dm_ported:${roomId}`;
        if (portedKeys.has(settingKey)) continue;
        const countRows = yield* sql<{ readonly cnt: number }>`
          SELECT COUNT(*) AS cnt FROM j3_messages WHERE channel_id = ${roomId}
        `.pipe(Effect.orElseSucceed(() => [{ cnt: 1 }]));
        const existingCount = Number(countRows[0]?.cnt ?? 0);
        if (existingCount > 0 || getThreadRecords === null) {
          yield* sql`
            INSERT INTO j3_settings (key, value, updated_at)
            VALUES (${settingKey}, '1', ${new Date().toISOString()})
            ON CONFLICT(key) DO NOTHING
          `.pipe(Effect.ignore({ log: true }));
          continue;
        }

        const ported: Array<{
          readonly senderId: string;
          readonly body: string;
          readonly createdAt: string;
        }> = [];
        for (const child of roomChildren) {
          const childShell = yield* readCachedShell(child.childId);
          if (childShell === null) continue;
          const childHandle = slugifySubagentHandle(childShell.title, child.childId);
          const records = yield* getThreadRecords(
            { projectId: childShell.projectId, threadId: childShell.id },
            ["messages"],
          ).pipe(Effect.orElseSucceed(() => ({ messages: [] })));
          for (const msg of records.messages) {
            const text = msg.text.trim();
            if (!text || RECOVERY_BOILERPLATE.test(text)) continue;
            const createdAt =
              typeof msg.createdAt === "string" ? msg.createdAt : DateTime.formatIso(msg.createdAt);
            if (msg.role === "user") {
              ported.push({
                senderId: child.parentThreadId,
                body: `@${childHandle}\n${text}`,
                createdAt,
              });
            } else if (msg.role === "assistant") {
              ported.push({
                senderId: child.childId,
                body: text,
                createdAt,
              });
            }
          }
        }

        ported.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        let lastMessageId: string | null = null;
        if (ported.length > 0) {
          yield* sql
            .withTransaction(
              Effect.gen(function* () {
                let seq = 0;
                for (const entry of ported) {
                  seq += 1;
                  const messageId = `msg_${NodeCrypto.randomUUID().slice(0, 12)}`;
                  lastMessageId = messageId;
                  yield* sql`
                  INSERT INTO j3_messages (
                    id, seq, channel_id, sender_kind, sender_id, body,
                    delivery_mode, target_agent_ids_json, visible_to_json,
                    broadcasted_at, hop_count, collapsed_into_ref, created_at
                  )
                  VALUES (
                    ${messageId}, ${seq}, ${roomId}, 'agent', ${entry.senderId}, ${entry.body},
                    'ambient', '[]', NULL, NULL, 0, NULL, ${entry.createdAt}
                  )
                `;
                }
                if (lastMessageId !== null) {
                  yield* sql`
                  INSERT INTO j3_channel_members (
                    channel_id, member_kind, member_id, last_seen_message_id
                  )
                  VALUES (${roomId}, 'user', 'user', ${lastMessageId})
                  ON CONFLICT(channel_id, member_kind, member_id)
                  DO UPDATE SET last_seen_message_id = excluded.last_seen_message_id
                `;
                }
              }),
            )
            .pipe(Effect.ignore({ log: true }));
        }
        yield* sql`
          INSERT INTO j3_settings (key, value, updated_at)
          VALUES (${settingKey}, '1', ${new Date().toISOString()})
          ON CONFLICT(key) DO NOTHING
        `.pipe(Effect.ignore({ log: true }));
      }
    });

    const snapshot = Effect.fn("RoomService.snapshot")(function* () {
      const syncedBots = yield* syncBots();
      yield* ensureSubagentRooms();
      yield* channels.autoArchiveInactiveAgentDms().pipe(Effect.ignore({ log: true }));
      yield* autoArchiveInactiveThreads(new Set(syncedBots.map((bot) => bot.id))).pipe(
        Effect.ignore({ log: true }),
      );
      const [all, unread, activity, userHandle, defaultConfig, dmCountRows] = yield* Effect.all([
        channels.listChannels(),
        inbox.listInbox("unread"),
        inbox.listActivity(30),
        getUserHandle(),
        readDefaultAgentConfig(),
        sql<{ readonly thread_id: string; readonly cnt: number }>`
          SELECT thread_id, COUNT(*) AS cnt FROM j3_dm_buffer GROUP BY thread_id
        `.pipe(Effect.orElseSucceed(() => [])),
      ]);
      const bots = yield* Effect.forEach(syncedBots, (bot) =>
        readShell(bot.id).pipe(
          Effect.map((shell) => {
            if (shell === null) return bot.kind === "daemon" ? bot : null;
            return shell.archivedAt === null && shell.deletedAt === null ? bot : null;
          }),
        ),
      ).pipe(Effect.map((list) => list.filter((bot): bot is J3Agent => bot !== null)));
      const summaryChannels = all.filter(
        (channel) =>
          channel.kind === "group" || channel.kind === "subagent" || channel.kind === "agent_dm",
      );
      const members = yield* Effect.forEach(summaryChannels, (channel) =>
        channels.listMembers(channel.id),
      );
      const roomCounts = yield* Effect.forEach(summaryChannels, (channel) =>
        Effect.gen(function* () {
          if (channel.archivedAt) {
            return { unreadCount: 0, mentionCount: 0 };
          }
          const cursorRows = yield* sql<{ readonly last_seen_message_id: string | null }>`
            SELECT last_seen_message_id FROM j3_channel_members
            WHERE channel_id = ${channel.id} AND member_kind = 'user' AND member_id = 'user'
            LIMIT 1
          `.pipe(Effect.orElseSucceed(() => []));
          const lastSeenId = cursorRows[0]?.last_seen_message_id ?? null;
          let lastSeenSeq = 0;
          if (lastSeenId !== null) {
            const seenRows = yield* sql<{ readonly seq: number }>`
              SELECT seq FROM j3_messages WHERE id = ${lastSeenId} LIMIT 1
            `.pipe(Effect.orElseSucceed(() => []));
            lastSeenSeq = seenRows[0]?.seq ?? 0;
          }
          const rows = yield* sql<{
            readonly body: string;
            readonly target_agent_ids_json: string;
            readonly visible_to_json: string | null;
          }>`
            SELECT body, target_agent_ids_json, visible_to_json FROM j3_messages
            WHERE channel_id = ${channel.id} AND seq > ${lastSeenSeq} AND sender_kind != 'user'
          `.pipe(Effect.orElseSucceed(() => []));
          let unreadCount = 0;
          let mentionCount = 0;
          for (const row of rows) {
            const visibleTo =
              row.visible_to_json === null ? null : parseStringArray(row.visible_to_json);
            if (visibleTo !== null && !visibleTo.includes("user")) continue;
            unreadCount += 1;
            const targetIds = parseStringArray(row.target_agent_ids_json);
            if (
              bodyPingsUser(row.body, userHandle) ||
              targetIds.includes("user") ||
              (visibleTo?.includes("user") ?? false)
            ) {
              mentionCount += 1;
            }
          }
          return { unreadCount, mentionCount };
        }),
      );
      const memberBotIds = [
        ...new Set(
          members.flatMap((list) =>
            list.filter((member) => member.memberKind === "agent").map((member) => member.memberId),
          ),
        ),
      ];
      const memberStates = yield* Effect.forEach(memberBotIds, (botId) =>
        readShell(botId).pipe(
          Effect.map((shell) => ({
            botId,
            inactive: shell === null || shell.archivedAt !== null || shell.deletedAt !== null,
            working: shell !== null && shell.activeRunId !== null,
          })),
        ),
      );
      const inactiveBotIds = new Set(
        memberStates.filter((entry) => entry.inactive).map((entry) => entry.botId),
      );
      const workingBotIds = new Set(
        memberStates
          .filter((entry) => !entry.inactive && entry.working)
          .map((entry) => entry.botId),
      );
      const summaries = summaryChannels.map((channel, index) => {
        const botIds = (members[index] ?? [])
          .filter((member) => member.memberKind === "agent" && !inactiveBotIds.has(member.memberId))
          .map((member) => member.memberId);
        const thinkingSet = new Set(thinking.get(channel.id) ?? []);
        if (channel.kind === "subagent") {
          const parentThreadId = channel.parentChannelId?.startsWith("thread_")
            ? channel.parentChannelId.slice("thread_".length)
            : null;
          for (const botId of botIds) {
            if (botId !== parentThreadId && workingBotIds.has(botId)) {
              thinkingSet.add(botId);
            }
          }
        }
        return {
          channel,
          botIds,
          thinkingBotIds: [...thinkingSet],
          unreadCount: roomCounts[index]?.unreadCount ?? 0,
          mentionCount: roomCounts[index]?.mentionCount ?? 0,
        };
      });
      const subagentProfiles = yield* buildSubagentProfiles(summaryChannels, members, syncedBots);
      return {
        bots,
        rooms: summaries.filter(
          (summary) =>
            (summary.channel.kind === "group" && !summary.channel.archivedAt) ||
            summary.channel.kind === "agent_dm",
        ),
        subagentRooms: summaries.filter((summary) => summary.channel.kind === "subagent"),
        subagentProfiles,
        policies: all.flatMap((channel) =>
          channel.t3ThreadId && channel.delegationPolicyJson
            ? [{ threadId: channel.t3ThreadId, policyJson: channel.delegationPolicyJson }]
            : [],
        ),
        inbox: unread,
        activity,
        userHandle,
        defaultPermissions: defaultConfig.permissions,
        defaultDelegationPolicy: defaultConfig.delegation,
        dmBufferCounts: dmCountRows.map((row) => ({
          threadId: row.thread_id,
          count: Number(row.cnt),
        })),
      };
    });

    yield* refreshAllContexts().pipe(Effect.ignore({ log: true }));

    const CROSS_DM_PING_RE = /(?:^|[\s([{'"])@!?([\p{L}\p{N}][\p{L}\p{N}_-]*)/giu;
    const LEGACY_THREAD_LINK_RE =
      /\[([^[\]\n]*)\]\(t3-context:\/\/v1\/thread\/([a-z0-9_-]{1,128})\)/gi;
    const forwardCrossDmPings = Effect.fn("RoomService.forwardCrossDmPings")(function* (input: {
      readonly sourceThreadId: string;
      readonly messageId: string;
      readonly text: string;
    }) {
      if (isJ3RoomWorkerThread(input.sourceThreadId)) return;
      const stripped = input.text
        .split(/(```[\s\S]*?```|`[^`\n]+`)/g)
        .filter((_, idx) => idx % 2 === 0)
        .join(" ");
      const handles = new Set<string>();
      for (const match of stripped.matchAll(CROSS_DM_PING_RE)) {
        const handle = match[1]?.toLowerCase();
        if (handle && handle !== "all") handles.add(handle);
      }
      const threadLinks = [...stripped.matchAll(LEGACY_THREAD_LINK_RE)].map((match) => ({
        label: match[1] ?? "",
        contextId: match[2] ?? "",
      }));
      if (handles.size === 0 && threadLinks.length === 0) return;
      const bots = yield* syncBots();
      const linkedBotIds = new Set<string>();
      for (const { label, contextId } of threadLinks) {
        const idCandidates = new Set([contextId, contextId.replace(/^thread_/, "")]);
        const labelHandle = normalizeAgentHandle(label);
        for (const bot of bots) {
          if (
            idCandidates.has(bot.id) ||
            (labelHandle !== "" && labelHandle === bot.name.toLowerCase())
          ) {
            linkedBotIds.add(bot.id);
          }
        }
      }
      const sourceBot = bots.find((b) => b.id === input.sourceThreadId) ?? null;
      const sourceLabel = sourceBot
        ? `agent:${sourceBot.name}`
        : `a chat thread (${input.sourceThreadId})`;
      const targets = bots.filter(
        (bot) =>
          bot.id !== input.sourceThreadId &&
          (handles.has(bot.name.toLowerCase()) || linkedBotIds.has(bot.id)),
      );
      for (const targetBot of targets) {
        const targetShell = yield* threads
          .getThreadShell(ThreadId.make(targetBot.id))
          .pipe(Effect.orElseSucceed(() => null));
        if (!targetShell) continue;
        const quoted = input.text
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n");
        const forwardedText = [
          `[Cross-DM ping] You were pinged in a message from the user to ${sourceLabel}:`,
          "",
          quoted,
        ].join("\n");
        yield* threads
          .sendToThread({
            projectId: targetShell.projectId,
            threadId: targetShell.id,
            commandId: CommandId.make(`j3-cross-dm:${input.messageId}:${targetBot.id}`),
            messageId: MessageId.make(NodeCrypto.randomUUID()),
            text: forwardedText,
            attachments: [],
            mode: "queue",
            createdBy: "user",
            creationSource: "server",
          })
          .pipe(Effect.ignore({ log: true }));
      }
    });

    registerJ3CrossDmPingHandler((input) => {
      fork(forwardCrossDmPings(input).pipe(Effect.ignoreCause({ log: true })));
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => registerJ3CrossDmPingHandler(null)));

    const archiveRoom: RoomService["Service"]["archiveRoom"] = Effect.fn("RoomService.archiveRoom")(
      function* (channelId, archived, reason) {
        const updated = yield* channels.setChannelArchived(channelId, archived);
        if (!archived) return updated;
        // Clear any pending inbox items for this room so archived rooms never leave stuck notifications.
        yield* sql`
        UPDATE j3_inbox_items
        SET status = 'resolved'
        WHERE channel_id = ${channelId} AND status != 'resolved'
      `.pipe(Effect.ignore({ log: true }));
        // Cancel any in-flight room worker turns (and their delegated subagents) so agents stop working on an archived chat.
        const workerRows = yield* sql<{ readonly room_thread_id: string | null }>`
        SELECT room_thread_id FROM j3_channel_members
        WHERE channel_id = ${channelId} AND room_thread_id IS NOT NULL
      `.pipe(Effect.orElseSucceed(() => []));
        const stopReason =
          reason ??
          (updated.kind === "agent_dm" ? "The agent archived this DM." : "This room was archived.");
        for (const row of workerRows) {
          const roomThreadId = row.room_thread_id;
          if (!roomThreadId) continue;
          yield* threads
            .dispatch({
              type: "thread.stop",
              commandId: CommandId.make(
                `j3-archive-stop:${channelId}:${roomThreadId}:${NodeCrypto.randomUUID().slice(0, 8)}`,
              ),
              threadId: ThreadId.make(roomThreadId),
              reason: stopReason,
            })
            .pipe(Effect.ignore({ log: true }));
        }
        return updated;
      },
    );

    return {
      snapshot,
      getDefaultAgentConfig,
      setDefaultAgentConfig,
      makeBot,
      removeBot,
      deleteRoom,
      archiveRoom,
      openOrReuseAgentDm,
      setThreadPolicy,
      post,
      scheduleCheckInbox,
      getUserHandle,
      setUserHandle,
      markRoomRead,
      listDmBuffer,
      appendDmBuffer,
      deleteDmBufferItem,
      flushDmBuffer,
    };
  }),
);
