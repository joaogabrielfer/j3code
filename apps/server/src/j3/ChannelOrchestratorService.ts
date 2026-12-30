// oxlint-disable effecttsgo/deterministic-keys effecttsgo/node-builtin-import effecttsgo/global-date-in-effect effecttsgo/global-json-in-effect effecttsgo/effect-fn-opportunity t3code/prefer-effect-fn t3code/no-em-dash-copy -- pre-existing J3 Phase 2 service; incremental cleanup tracked separately.
import * as NodeCrypto from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import {
  J3OperationError,
  type J3AddChannelMemberInput,
  type J3AgentDeltaDigest,
  type J3AgentDeltaEntry,
  type J3Channel,
  type J3ChannelKind,
  type J3ChannelMember,
  type J3ChannelMessage,
  type J3CreateChannelInput,
  type J3DelegationPolicy,
  type J3DeliveryMode,
  type J3PostChannelMessageInput,
  type J3PostChannelMessageResult,
  type J3SpawnSubchatInput,
} from "@t3tools/contracts";

import { AgentRegistryService, normalizeAgentHandle } from "./AgentRegistryService.ts";
import { InboxActivityService } from "./InboxActivityService.ts";
import { J3Database } from "./persistence/J3Database.ts";

export interface ParsedMention {
  readonly handle: string;
  readonly isWhisper: boolean;
}

/**
 * Extracts `@handle` (public ping) and `@!handle` (whisper) mentions from message text,
 * skipping fenced code blocks and email addresses.
 */
export function parseChannelMentions(body: string): ReadonlyArray<ParsedMention> {
  const withoutCodeFences = body.replace(/```[\s\S]*?```/g, " ");
  const regex = /(?:^|[\s([{"'])@(!)?([a-zA-Z0-9][a-zA-Z0-9_-]*)/g;
  const seen = new Map<string, boolean>();
  for (const match of withoutCodeFences.matchAll(regex)) {
    const rawHandle = match[2];
    if (!rawHandle) continue;
    const handle = normalizeAgentHandle(rawHandle);
    if (!handle) continue;
    const isWhisper = match[1] === "!";
    // If mentioned both with and without !, whisper wins for safety
    seen.set(handle, (seen.get(handle) ?? false) || isWhisper);
  }
  return Array.from(seen.entries()).map(([handle, isWhisper]) => ({ handle, isWhisper }));
}

const RAW_DELEGATED_HANDLE_RE = /^thread[-:_]delegated[-:_]task\b/i;

/**
 * Converts a subagent title into a clean kebab-case `@handle` (max 28 chars),
 * falling back to `subagent-<6-char-hash>` when empty or a raw delegated-task ID.
 */
export function slugifySubagentHandle(title: string | null | undefined, threadId: string): string {
  const shortHash = NodeCrypto.createHash("sha256").update(threadId).digest("hex").slice(0, 6);
  const raw = (title ?? "").trim();
  if (!raw || RAW_DELEGATED_HANDLE_RE.test(raw)) {
    return `subagent-${shortHash}`;
  }
  const slug = raw
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28)
    .replace(/-+$/g, "");
  if (!slug || slug === "new-thread" || slug === "new-chat" || RAW_DELEGATED_HANDLE_RE.test(slug)) {
    return `subagent-${shortHash}`;
  }
  return slug;
}

export function normalizeUserHandle(raw: string): string {
  const normalized = raw
    .trim()
    .replace(/^@+/, "")
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalized === "" ? "user" : normalized;
}

const foldDiacritics = (value: string): string =>
  value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

/**
 * Whether a message mentions the user with `@handle`, an ASCII folded alias of it,
 * `@user`, or `@all`, ignoring fenced and inline code spans.
 */
export function bodyPingsUser(body: string, userHandle: string): boolean {
  const withoutCode = body
    .split(/(```[\s\S]*?```|`[^`\n]+`)/g)
    .filter((_, index) => index % 2 === 0)
    .join(" ");
  const targets = new Set(["user", "all", foldDiacritics(normalizeUserHandle(userHandle))]);
  for (const match of withoutCode.matchAll(/(?:^|[\s([{"'])@([\p{L}\p{N}_-]+)/gu)) {
    const handle = match[1];
    if (handle && targets.has(foldDiacritics(handle))) return true;
  }
  return false;
}

export const AGENT_HOP_COOLDOWN_MS = 5 * 60_000;

export function computeNextAgentHopCount(
  latest:
    | { readonly senderKind: string; readonly hopCount: number; readonly createdAt: string }
    | undefined,
  nowMs: number,
  cooldownMs = AGENT_HOP_COOLDOWN_MS,
): number {
  if (!latest || latest.senderKind !== "agent") return 1;
  const prevMs = Date.parse(latest.createdAt);
  if (!Number.isFinite(prevMs) || nowMs - prevMs >= cooldownMs) return 1;
  return Math.max(1, latest.hopCount) + 1;
}

export type J3AgentDeltaEntryWithSenderKind = J3AgentDeltaEntry & {
  readonly senderKind: "user" | "agent" | "system";
};

export type J3AgentDeltaDigestWithSenderKind = Omit<J3AgentDeltaDigest, "entries"> & {
  readonly entries: ReadonlyArray<J3AgentDeltaEntryWithSenderKind>;
};

export class J3NotFoundError extends Schema.TaggedError<J3NotFoundError>()("J3NotFoundError", {
  message: Schema.String,
}) {}

export interface ChannelOrchestratorServiceShape {
  readonly listChannels: (filter?: {
    readonly kind?: J3ChannelKind;
    readonly parentChannelId?: string;
  }) => Effect.Effect<ReadonlyArray<J3Channel>, J3OperationError>;
  readonly getChannel: (channelId: string) => Effect.Effect<J3Channel | null, J3OperationError>;
  readonly createChannel: (
    input: J3CreateChannelInput & {
      readonly creatorAgentId?: string | null;
      readonly autoArchiveAfterHours?: number | null;
    },
  ) => Effect.Effect<J3Channel, J3OperationError>;
  readonly listMembers: (
    channelId: string,
  ) => Effect.Effect<ReadonlyArray<J3ChannelMember>, J3OperationError>;
  readonly addMember: (
    input: J3AddChannelMemberInput,
  ) => Effect.Effect<J3ChannelMember, J3OperationError>;
  readonly joinChannel: (channelId: string) => Effect.Effect<J3Channel, J3OperationError>;
  readonly joinChannelAsUser: (channelId: string) => Effect.Effect<J3Channel, J3OperationError>;
  readonly listMessages: (
    channelId: string,
    viewerId?: string,
  ) => Effect.Effect<ReadonlyArray<J3ChannelMessage>, J3OperationError>;
  readonly postMessage: (
    input: J3PostChannelMessageInput,
    options?: { readonly handleToAgentId?: ReadonlyMap<string, string> },
  ) => Effect.Effect<J3PostChannelMessageResult, J3OperationError>;
  readonly broadcastWhisper: (
    messageId: string,
  ) => Effect.Effect<J3ChannelMessage, J3OperationError>;
  readonly spawnSubchat: (
    input: J3SpawnSubchatInput & { readonly includeCreator?: boolean },
  ) => Effect.Effect<J3Channel, J3OperationError>;
  readonly compileAgentDelta: (
    channelId: string,
    agentId: string,
  ) => Effect.Effect<J3AgentDeltaDigestWithSenderKind, J3OperationError>;
  readonly advanceAgentCursor: (
    channelId: string,
    agentId: string,
    lastSeenMessageId: string,
  ) => Effect.Effect<void, J3OperationError>;
  readonly updateDelegationPolicy: (
    channelId: string,
    policy: J3DelegationPolicy,
  ) => Effect.Effect<J3Channel, J3OperationError>;
  readonly selfRenameChannel: (
    channelId: string,
    newName: string,
  ) => Effect.Effect<J3Channel, J3OperationError>;
  readonly moveChannelProject: (
    channelId: string,
    projectId: string | null,
  ) => Effect.Effect<J3Channel, J3OperationError | J3NotFoundError>;
  readonly setChannelArchived: (
    channelId: string,
    archived: boolean,
  ) => Effect.Effect<J3Channel, J3OperationError>;
  readonly setChannelAutoArchiveHours: (
    channelId: string,
    hours: number | null,
  ) => Effect.Effect<J3Channel, J3OperationError>;
  readonly autoArchiveInactiveAgentDms: (
    nowIso?: string,
  ) => Effect.Effect<ReadonlyArray<string>, J3OperationError>;
}

export class ChannelOrchestratorService extends Context.Service<
  ChannelOrchestratorService,
  ChannelOrchestratorServiceShape
>()("j3/ChannelOrchestratorService") {}

interface ChannelRow {
  readonly id: string;
  readonly kind: J3ChannelKind;
  readonly parent_channel_id: string | null;
  readonly t3_thread_id: string | null;
  readonly project_id: string | null;
  readonly title: string;
  readonly previous_name: string | null;
  readonly delegation_policy_json: string | null;
  readonly ping_by_default: number;
  readonly user_joined: number;
  readonly default_agent_id: string | null;
  readonly max_agent_hops: number;
  readonly memory_tree_id: string | null;
  readonly archived_at: string | null;
  readonly creator_agent_id: string | null;
  readonly auto_archive_after_hours: number | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface MemberRow {
  readonly channel_id: string;
  readonly member_kind: "user" | "agent";
  readonly member_id: string;
  readonly ambient_mode: "passive" | "active";
  readonly last_seen_message_id: string | null;
}

interface MessageRow {
  readonly id: string;
  readonly seq: number;
  readonly channel_id: string;
  readonly sender_kind: "user" | "agent" | "system";
  readonly sender_id: string;
  readonly body: string;
  readonly delivery_mode: J3DeliveryMode;
  readonly target_agent_ids_json: string;
  readonly visible_to_json: string | null;
  readonly broadcasted_at: string | null;
  readonly hop_count: number;
  readonly collapsed_into_ref: string | null;
  readonly created_at: string;
}

const parseStringArray = (json: string | null): ReadonlyArray<string> | null => {
  if (json === null) return null;
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
};

const mapChannelRow = (row: ChannelRow): J3Channel => ({
  id: row.id,
  kind: row.kind,
  parentChannelId: row.parent_channel_id,
  t3ThreadId: row.t3_thread_id,
  projectId: row.project_id,
  title: row.title,
  previousName: row.previous_name ?? null,
  delegationPolicyJson: row.delegation_policy_json ?? null,
  pingByDefault: row.ping_by_default === 1,
  userJoined: row.user_joined === 1,
  defaultAgentId: row.default_agent_id,
  maxAgentHops: row.max_agent_hops,
  memoryTreeId: row.memory_tree_id,
  archivedAt: row.archived_at ?? null,
  creatorAgentId: row.creator_agent_id ?? null,
  autoArchiveAfterHours: row.auto_archive_after_hours ?? null,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const mapMemberRow = (row: MemberRow): J3ChannelMember => ({
  channelId: row.channel_id,
  memberKind: row.member_kind,
  memberId: row.member_id,
  ambientMode: row.ambient_mode,
  lastSeenMessageId: row.last_seen_message_id,
});

const mapMessageRow = (row: MessageRow): J3ChannelMessage => ({
  id: row.id,
  seq: row.seq,
  channelId: row.channel_id,
  senderKind: row.sender_kind,
  senderId: row.sender_id,
  body: row.body,
  deliveryMode: row.delivery_mode,
  targetAgentIds: [...(parseStringArray(row.target_agent_ids_json) ?? [])],
  visibleTo: parseStringArray(row.visible_to_json)
    ? [...(parseStringArray(row.visible_to_json) ?? [])]
    : null,
  broadcastedAt: row.broadcasted_at,
  hopCount: row.hop_count,
  collapsedIntoRef: row.collapsed_into_ref,
  createdAt: row.created_at,
});

const isVisibleToViewer = (message: J3ChannelMessage, viewerId: string | undefined): boolean => {
  if (!viewerId) return true;
  if (message.visibleTo === null) return true;
  return message.visibleTo.includes(viewerId) || message.senderId === viewerId;
};

const toOpError = (prefix: string) => (cause: unknown) =>
  new J3OperationError({
    message: `${prefix}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

export const layer = Layer.effect(
  ChannelOrchestratorService,
  Effect.gen(function* () {
    const { sql } = yield* J3Database;
    const agents = yield* AgentRegistryService;
    const inbox = yield* InboxActivityService;

    const listChannels: ChannelOrchestratorServiceShape["listChannels"] = (filter) =>
      (filter?.parentChannelId
        ? sql<ChannelRow>`
            SELECT * FROM j3_channels
            WHERE parent_channel_id = ${filter.parentChannelId}
            ORDER BY updated_at DESC
          `
        : filter?.kind
          ? sql<ChannelRow>`
              SELECT * FROM j3_channels
              WHERE kind = ${filter.kind}
              ORDER BY updated_at DESC
            `
          : sql<ChannelRow>`
              SELECT * FROM j3_channels
              WHERE kind != 'scratch'
              ORDER BY updated_at DESC
            `
      ).pipe(
        Effect.map((rows) => rows.map(mapChannelRow)),
        Effect.mapError(toOpError("Failed to list channels")),
      );

    const getChannel: ChannelOrchestratorServiceShape["getChannel"] = (channelId) =>
      sql<ChannelRow>`SELECT * FROM j3_channels WHERE id = ${channelId} LIMIT 1`.pipe(
        Effect.map((rows) => (rows[0] ? mapChannelRow(rows[0]) : null)),
        Effect.mapError(toOpError("Failed to get channel")),
      );

    const listMembers: ChannelOrchestratorServiceShape["listMembers"] = (channelId) =>
      sql<MemberRow>`
        SELECT * FROM j3_channel_members WHERE channel_id = ${channelId}
      `.pipe(
        Effect.map((rows) => rows.map(mapMemberRow)),
        Effect.mapError(toOpError("Failed to list channel members")),
      );

    const addMember: ChannelOrchestratorServiceShape["addMember"] = (input) =>
      Effect.gen(function* () {
        if (input.memberKind === "agent") {
          const channel = yield* getChannel(input.channelId);
          if (channel?.kind === "agent_dm") {
            const members = yield* listMembers(input.channelId);
            const existingAgentIds = new Set(
              members.filter((m) => m.memberKind === "agent").map((m) => m.memberId),
            );
            if (!existingAgentIds.has(input.memberId) && existingAgentIds.size >= 2) {
              return yield* new J3OperationError({
                message: "Agent 1:1 DMs are limited to 2 agents.",
              });
            }
          }
        }
        const ambientMode = input.ambientMode ?? "passive";
        yield* sql`
          INSERT INTO j3_channel_members (
            channel_id, member_kind, member_id, ambient_mode, last_seen_message_id
          ) VALUES (
            ${input.channelId}, ${input.memberKind}, ${input.memberId}, ${ambientMode}, NULL
          )
          ON CONFLICT(channel_id, member_kind, member_id)
          DO UPDATE SET ambient_mode = excluded.ambient_mode
        `.pipe(Effect.mapError(toOpError("Failed to add channel member")));

        return {
          channelId: input.channelId,
          memberKind: input.memberKind,
          memberId: input.memberId,
          ambientMode,
          lastSeenMessageId: null,
        };
      });

    const createChannel: ChannelOrchestratorServiceShape["createChannel"] = (input) =>
      Effect.gen(function* () {
        const id = `chan_${NodeCrypto.randomUUID().slice(0, 12)}`;
        const now = new Date().toISOString();
        const isAgentDm = input.kind === "agent_dm";
        const pingByDefault = input.pingByDefault ?? (input.kind === "direct" || isAgentDm);
        const userJoined = input.userJoined ?? (input.kind !== "subagent" && !isAgentDm);
        const parentChannelId = isAgentDm ? null : (input.parentChannelId ?? null);
        const projectId = isAgentDm ? null : (input.projectId ?? null);
        const maxAgentHops = Math.max(0, Math.floor(input.maxAgentHops ?? 8));
        const memoryTreeId = `mem_${id}`;
        const defaultAgentId = input.defaultAgentId ?? input.agentIds?.[0] ?? null;
        const creatorAgentId = input.creatorAgentId ?? null;
        const autoArchiveAfterHours =
          input.autoArchiveAfterHours !== undefined
            ? input.autoArchiveAfterHours !== null &&
              Number.isFinite(input.autoArchiveAfterHours) &&
              input.autoArchiveAfterHours > 0
              ? input.autoArchiveAfterHours
              : null
            : isAgentDm
              ? 24
              : null;

        yield* sql`
          INSERT INTO j3_channels (
            id, kind, parent_channel_id, t3_thread_id, project_id,
            title, ping_by_default, user_joined, default_agent_id,
            max_agent_hops, memory_tree_id, creator_agent_id,
            auto_archive_after_hours, created_at, updated_at
          ) VALUES (
            ${id}, ${input.kind}, ${parentChannelId},
            ${input.t3ThreadId ?? null}, ${projectId},
            ${input.title}, ${pingByDefault ? 1 : 0}, ${userJoined ? 1 : 0},
            ${defaultAgentId}, ${maxAgentHops}, ${memoryTreeId}, ${creatorAgentId},
            ${autoArchiveAfterHours}, ${now}, ${now}
          )
        `.pipe(Effect.mapError(toOpError("Failed to create channel")));

        if (userJoined) {
          yield* addMember({ channelId: id, memberKind: "user", memberId: "user" });
        }
        for (const agentId of input.agentIds ?? []) {
          yield* addMember({ channelId: id, memberKind: "agent", memberId: agentId });
        }

        return {
          id,
          kind: input.kind,
          parentChannelId,
          t3ThreadId: input.t3ThreadId ?? null,
          projectId,
          title: input.title,
          pingByDefault,
          userJoined,
          defaultAgentId,
          maxAgentHops,
          memoryTreeId,
          archivedAt: null,
          creatorAgentId,
          autoArchiveAfterHours,
          createdAt: now,
          updatedAt: now,
        };
      });

    const joinChannelAsUser: ChannelOrchestratorServiceShape["joinChannelAsUser"] = (channelId) =>
      Effect.gen(function* () {
        const existing = yield* getChannel(channelId);
        if (!existing) {
          return yield* new J3OperationError({ message: `Channel not found: ${channelId}` });
        }
        const now = new Date().toISOString();
        yield* sql`
          UPDATE j3_channels SET user_joined = 1, updated_at = ${now} WHERE id = ${channelId}
        `.pipe(Effect.mapError(toOpError("Failed to join channel")));
        yield* sql`
          INSERT INTO j3_channel_members (
            channel_id, member_kind, member_id, ambient_mode, last_seen_message_id
          ) VALUES (${channelId}, 'user', 'user', 'passive', NULL)
          ON CONFLICT(channel_id, member_kind, member_id) DO NOTHING
        `.pipe(Effect.mapError(toOpError("Failed to add user channel member")));
        return { ...existing, userJoined: true, updatedAt: now };
      });

    const joinChannel: ChannelOrchestratorServiceShape["joinChannel"] = joinChannelAsUser;

    const listMessages: ChannelOrchestratorServiceShape["listMessages"] = (channelId, viewerId) =>
      sql<MessageRow>`
        SELECT * FROM j3_messages
        WHERE channel_id = ${channelId}
        ORDER BY seq ASC
      `.pipe(
        Effect.map((rows) =>
          rows.map(mapMessageRow).filter((msg) => isVisibleToViewer(msg, viewerId)),
        ),
        Effect.mapError(toOpError("Failed to list channel messages")),
      );

    const postMessage: ChannelOrchestratorServiceShape["postMessage"] = (input, options) =>
      Effect.gen(function* () {
        const channel = yield* getChannel(input.channelId);
        if (!channel) {
          return yield* new J3OperationError({ message: `Channel not found: ${input.channelId}` });
        }

        const senderKind = input.senderKind ?? "user";
        const senderId = input.senderId ?? "user";

        if (senderKind === "user" && !channel.userJoined) {
          return yield* new J3OperationError({
            message: "Join this subagent inner chat before sending messages.",
          });
        }

        const members = yield* listMembers(input.channelId);
        const agentMembers = members.filter((m) => m.memberKind === "agent");
        const memberAgentIds = new Set(agentMembers.map((m) => m.memberId));
        const allRegisteredAgents = yield* agents.listAgents();
        // Only resolve @mentions against bots and subagents that are actually members of this channel.
        const channelAgents = allRegisteredAgents.filter((a) => memberAgentIds.has(a.id));
        const agentByHandle = new Map(channelAgents.map((a) => [a.name.toLowerCase(), a.id]));
        const agentById = new Map(channelAgents.map((a) => [a.id, a.id]));
        if (options?.handleToAgentId) {
          for (const [handle, agentId] of options.handleToAgentId) {
            const normalized = normalizeAgentHandle(handle);
            if (normalized && memberAgentIds.has(agentId) && !agentByHandle.has(normalized)) {
              agentByHandle.set(normalized, agentId);
            }
          }
        }

        const parsedMentions = parseChannelMentions(input.body);
        const resolvedTargets = new Set<string>(
          (input.targetAgentIds ?? []).filter((id) => id === "user" || memberAgentIds.has(id)),
        );
        let hasWhisperMention = false;

        for (const mention of parsedMentions) {
          if (mention.handle === "all") {
            for (const m of agentMembers) resolvedTargets.add(m.memberId);
            if (mention.isWhisper) hasWhisperMention = true;
            continue;
          }
          const matchedId =
            agentByHandle.get(mention.handle) ??
            agentById.get(mention.handle) ??
            (memberAgentIds.has(mention.handle) ? mention.handle : undefined);
          if (matchedId) {
            resolvedTargets.add(matchedId);
            if (mention.isWhisper) hasWhisperMention = true;
          }
        }

        // Remove self-ping if an agent mentions itself
        if (senderKind === "agent") {
          resolvedTargets.delete(senderId);
        }

        let deliveryMode: J3DeliveryMode;
        if (input.deliveryMode) {
          deliveryMode = input.deliveryMode;
        } else if (hasWhisperMention && resolvedTargets.size > 0) {
          deliveryMode = "whisper";
        } else if (resolvedTargets.size > 0) {
          deliveryMode = "ping";
        } else if (channel.pingByDefault && senderKind === "user") {
          deliveryMode = "ping";
          const fallbackTarget = channel.defaultAgentId ?? agentMembers[0]?.memberId;
          if (fallbackTarget) resolvedTargets.add(fallbackTarget);
        } else if (channel.kind === "agent_dm" && channel.pingByDefault && senderKind === "agent") {
          deliveryMode = "ping";
          const peerAgentId = agentMembers.find((m) => m.memberId !== senderId)?.memberId;
          if (peerAgentId) resolvedTargets.add(peerAgentId);
        } else {
          deliveryMode = "ambient";
        }

        const targetAgentIds = Array.from(resolvedTargets);
        const visibleTo =
          deliveryMode === "whisper" ? Array.from(new Set([senderId, ...targetAgentIds])) : null;

        const latestRows = yield* sql<{
          readonly sender_kind: "user" | "agent" | "system";
          readonly hop_count: number;
          readonly created_at: string;
        }>`
          SELECT sender_kind, hop_count, created_at FROM j3_messages
          WHERE channel_id = ${input.channelId}
          ORDER BY seq DESC
          LIMIT 1
        `.pipe(Effect.mapError(toOpError("Failed to read latest channel message")));
        const latestRow = latestRows[0];
        const nowMs = Date.now();
        let hopCount = 0;
        if (senderKind === "agent") {
          const latest = latestRow
            ? {
                senderKind: latestRow.sender_kind,
                hopCount: latestRow.hop_count,
                createdAt: latestRow.created_at,
              }
            : undefined;
          if (input.hopCount === undefined) {
            hopCount = computeNextAgentHopCount(latest, nowMs);
          } else {
            const prevMs = latestRow ? Date.parse(latestRow.created_at) : Number.NaN;
            const cooledDown = !Number.isFinite(prevMs) || nowMs - prevMs >= AGENT_HOP_COOLDOWN_MS;
            hopCount =
              latestRow && latestRow.sender_kind === "agent" && cooledDown
                ? 1
                : Math.max(0, Math.floor(input.hopCount));
          }
        }

        const id = `msg_${NodeCrypto.randomUUID().slice(0, 12)}`;
        const now = new Date(nowMs).toISOString();

        yield* sql`
          INSERT INTO j3_messages (
            id, seq, channel_id, sender_kind, sender_id, body,
            delivery_mode, target_agent_ids_json, visible_to_json,
            broadcasted_at, hop_count, collapsed_into_ref, created_at
          )
          SELECT
            ${id}, COALESCE(MAX(seq), 0) + 1, ${input.channelId}, ${senderKind}, ${senderId}, ${input.body},
            ${deliveryMode}, ${JSON.stringify(targetAgentIds)},
            ${visibleTo ? JSON.stringify(visibleTo) : null},
            NULL, ${hopCount}, NULL, ${now}
          FROM j3_messages
          WHERE channel_id = ${input.channelId}
        `.pipe(Effect.mapError(toOpError("Failed to insert channel message")));

        const seqRows = yield* sql<{ readonly seq: number }>`
          SELECT seq FROM j3_messages WHERE id = ${id} LIMIT 1
        `.pipe(Effect.mapError(toOpError("Failed to read inserted message sequence")));
        const nextSeq = seqRows[0]?.seq ?? 1;

        yield* sql`
          UPDATE j3_channels SET updated_at = ${now} WHERE id = ${input.channelId}
        `.pipe(Effect.mapError(toOpError("Failed to update channel timestamp")));

        // Advance the sending agent's own cursor so it never re-reads its own message as unread.
        if (senderKind === "agent" && memberAgentIds.has(senderId)) {
          yield* sql`
            UPDATE j3_channel_members
            SET last_seen_message_id = ${id}
            WHERE channel_id = ${input.channelId} AND member_kind = 'agent' AND member_id = ${senderId}
          `.pipe(Effect.mapError(toOpError("Failed to advance sender cursor")));
        }

        let wakeAgentIds: Array<string> = [];
        if (deliveryMode === "ping" || deliveryMode === "whisper") {
          wakeAgentIds = [...targetAgentIds];
        } else {
          // Ambient: 0-token passive by default; only wake opt-in 'active' watchers
          wakeAgentIds = agentMembers
            .filter((m) => m.ambientMode === "active" && m.memberId !== senderId)
            .map((m) => m.memberId);
        }

        let escalatedToInbox = false;
        if (
          senderKind === "agent" &&
          wakeAgentIds.some((agentId) => agentId !== "user") &&
          channel.maxAgentHops > 0 &&
          hopCount >= channel.maxAgentHops
        ) {
          wakeAgentIds = [];
          escalatedToInbox = true;
          yield* inbox.pingUserInbox({
            channelId: channel.id,
            messageId: id,
            agentId: senderId,
            summary: `Agent ping chain paused after ${hopCount} hops in "${channel.title}" — review needed.`,
          });
        }

        const message: J3ChannelMessage = {
          id,
          seq: nextSeq,
          channelId: input.channelId,
          senderKind,
          senderId,
          body: input.body,
          deliveryMode,
          targetAgentIds,
          visibleTo,
          broadcastedAt: null,
          hopCount,
          collapsedIntoRef: null,
          createdAt: now,
        };

        return { message, wakeAgentIds, escalatedToInbox };
      });

    const broadcastWhisper: ChannelOrchestratorServiceShape["broadcastWhisper"] = (messageId) =>
      Effect.gen(function* () {
        const rows = yield* sql<MessageRow>`
          SELECT * FROM j3_messages WHERE id = ${messageId} LIMIT 1
        `.pipe(Effect.mapError(toOpError("Failed to load message for broadcast")));
        const existing = rows[0];
        if (!existing) {
          return yield* new J3OperationError({ message: `Message not found: ${messageId}` });
        }
        const now = new Date().toISOString();
        yield* sql`
          UPDATE j3_messages
          SET visible_to_json = NULL,
              broadcasted_at = ${now}
          WHERE id = ${messageId}
        `.pipe(Effect.mapError(toOpError("Failed to broadcast whisper")));

        yield* inbox.recordActivity({
          channelId: existing.channel_id,
          actor: "user",
          eventType: "whisper_broadcast",
          summary: `Shared whisper message #${existing.seq} with the full channel.`,
        });

        return {
          ...mapMessageRow(existing),
          visibleTo: null,
          broadcastedAt: now,
        };
      });

    const spawnSubchat: ChannelOrchestratorServiceShape["spawnSubchat"] = (input) =>
      Effect.gen(function* () {
        const channel = yield* createChannel({
          kind: "subagent",
          title: input.title,
          parentChannelId: input.parentChannelId,
          pingByDefault: false,
          userJoined: false,
          agentIds: [...input.agentIds],
        });

        if (
          input.creatorAgentId &&
          (input.includeCreator === true || input.agentIds.length === 0)
        ) {
          yield* addMember({
            channelId: channel.id,
            memberKind: "agent",
            memberId: input.creatorAgentId,
          });
        }

        if (input.initialPrompt) {
          yield* postMessage({
            channelId: channel.id,
            body: input.initialPrompt,
            senderKind: input.creatorAgentId ? "agent" : "system",
            senderId: input.creatorAgentId ?? "system",
            deliveryMode: "ping",
            targetAgentIds: [...input.agentIds],
            hopCount: 1,
          });
        }

        yield* inbox.recordActivity({
          channelId: input.parentChannelId,
          actor: input.creatorAgentId ?? "system",
          eventType: "subchat_spawned",
          summary: `Spawned subagent inner chat "${input.title}"`,
          refUri: `chan:${channel.id}`,
        });

        return channel;
      });

    const compileAgentDelta: ChannelOrchestratorServiceShape["compileAgentDelta"] = (
      channelId,
      agentId,
    ) =>
      Effect.gen(function* () {
        const memberRows = yield* sql<MemberRow>`
          SELECT * FROM j3_channel_members
          WHERE channel_id = ${channelId} AND member_kind = 'agent' AND member_id = ${agentId}
          LIMIT 1
        `.pipe(Effect.mapError(toOpError("Failed to read agent cursor")));

        const lastSeenId = memberRows[0]?.last_seen_message_id ?? null;
        let lastSeenSeq = 0;
        let lastSeenCreatedAt = "";

        if (lastSeenId) {
          const seenRows = yield* sql<{ readonly seq: number; readonly created_at: string }>`
            SELECT seq, created_at FROM j3_messages WHERE id = ${lastSeenId} LIMIT 1
          `.pipe(Effect.mapError(toOpError("Failed to resolve cursor sequence")));
          if (seenRows[0]) {
            lastSeenSeq = seenRows[0].seq;
            lastSeenCreatedAt = seenRows[0].created_at;
          }
        }

        const allRows = yield* sql<MessageRow>`
          SELECT * FROM j3_messages
          WHERE channel_id = ${channelId}
          ORDER BY seq ASC
        `.pipe(Effect.mapError(toOpError("Failed to load messages for delta digest")));

        const entries: Array<J3AgentDeltaEntryWithSenderKind> = [];
        let latestSeq = lastSeenSeq;

        for (const row of allRows) {
          const msg = mapMessageRow(row);
          if (!isVisibleToViewer(msg, agentId)) continue;
          if (msg.senderKind === "agent" && msg.senderId === agentId) continue;

          const isNewBySeq = msg.seq > lastSeenSeq;
          const isNewlyBroadcastedWhisper =
            msg.broadcastedAt !== null &&
            lastSeenCreatedAt !== "" &&
            msg.broadcastedAt > lastSeenCreatedAt &&
            msg.seq <= lastSeenSeq;

          if (!isNewBySeq && !isNewlyBroadcastedWhisper) continue;

          const tag: J3AgentDeltaEntry["tag"] =
            msg.broadcastedAt !== null ? "shared_whisper" : msg.deliveryMode;

          entries.push({
            messageId: msg.id,
            seq: msg.seq,
            senderId: msg.senderId,
            senderKind: msg.senderKind,
            tag,
            body: msg.body,
            createdAt: msg.createdAt,
          });
          if (msg.seq > latestSeq) latestSeq = msg.seq;
        }

        const formattedPromptPrefix =
          entries.length === 0
            ? ""
            : [
                `[Channel delta: ${entries.length} unseen message(s)]`,
                ...entries.map((e) => `#${e.seq} [${e.tag}] ${e.senderId}: ${e.body}`),
              ].join("\n");

        return {
          channelId,
          agentId,
          entries,
          latestSeq,
          formattedPromptPrefix,
        };
      });

    const advanceAgentCursor: ChannelOrchestratorServiceShape["advanceAgentCursor"] = (
      channelId,
      agentId,
      lastSeenMessageId,
    ) =>
      sql`
        UPDATE j3_channel_members
        SET last_seen_message_id = ${lastSeenMessageId}
        WHERE channel_id = ${channelId} AND member_kind = 'agent' AND member_id = ${agentId}
      `.pipe(Effect.asVoid, Effect.mapError(toOpError("Failed to advance agent read cursor")));

    const updateDelegationPolicy: ChannelOrchestratorServiceShape["updateDelegationPolicy"] = (
      channelId,
      policy,
    ) =>
      Effect.gen(function* () {
        const existing = yield* getChannel(channelId);
        if (!existing) {
          return yield* new J3OperationError({ message: `Channel not found: ${channelId}` });
        }
        const policyJson = JSON.stringify(policy);
        const now = new Date().toISOString();
        yield* sql`
          UPDATE j3_channels
          SET delegation_policy_json = ${policyJson}, updated_at = ${now}
          WHERE id = ${channelId}
        `.pipe(Effect.mapError(toOpError("Failed to update channel delegation policy")));
        return { ...existing, delegationPolicyJson: policyJson, updatedAt: now };
      });

    const selfRenameChannel: ChannelOrchestratorServiceShape["selfRenameChannel"] = (
      channelId,
      newName,
    ) =>
      Effect.gen(function* () {
        const existing = yield* getChannel(channelId);
        if (!existing) {
          return yield* new J3OperationError({ message: `Channel not found: ${channelId}` });
        }
        const kebab = normalizeAgentHandle(newName);
        if (!kebab) {
          return yield* new J3OperationError({ message: "Channel name must be valid kebab-case" });
        }
        const now = new Date().toISOString();
        const prevName =
          kebab !== existing.title ? existing.title : (existing.previousName ?? null);
        yield* sql`
          UPDATE j3_channels
          SET title = ${kebab}, previous_name = ${prevName}, updated_at = ${now}
          WHERE id = ${channelId}
        `.pipe(Effect.mapError(toOpError("Failed to rename channel")));
        return { ...existing, title: kebab, previousName: prevName, updatedAt: now };
      });

    const moveChannelProject: ChannelOrchestratorServiceShape["moveChannelProject"] = (
      channelId,
      projectId,
    ) =>
      Effect.gen(function* () {
        const existing = yield* getChannel(channelId);
        if (!existing) {
          return yield* new J3NotFoundError({ message: `Channel not found: ${channelId}` });
        }
        const now = new Date().toISOString();
        yield* sql`
          UPDATE j3_channels
          SET project_id = ${projectId}, updated_at = ${now}
          WHERE id = ${channelId}
        `.pipe(Effect.mapError(toOpError("Failed to move channel to project")));
        return { ...existing, projectId, updatedAt: now };
      });

    const setChannelArchived: ChannelOrchestratorServiceShape["setChannelArchived"] = (
      channelId,
      archived,
    ) =>
      Effect.gen(function* () {
        const existing = yield* getChannel(channelId);
        if (!existing) {
          return yield* new J3OperationError({ message: `Channel not found: ${channelId}` });
        }
        const now = new Date().toISOString();
        const archivedAt = archived ? now : null;
        yield* sql`
          UPDATE j3_channels
          SET archived_at = ${archivedAt}, updated_at = ${now}
          WHERE id = ${channelId}
        `.pipe(Effect.mapError(toOpError("Failed to update channel archive state")));
        return { ...existing, archivedAt, updatedAt: now };
      });

    const setChannelAutoArchiveHours: ChannelOrchestratorServiceShape["setChannelAutoArchiveHours"] =
      (channelId, hours) =>
        Effect.gen(function* () {
          const existing = yield* getChannel(channelId);
          if (!existing) {
            return yield* new J3OperationError({ message: `Channel not found: ${channelId}` });
          }
          const normalized = hours !== null && Number.isFinite(hours) && hours > 0 ? hours : null;
          const now = new Date().toISOString();
          yield* sql`
            UPDATE j3_channels
            SET auto_archive_after_hours = ${normalized}, updated_at = ${now}
            WHERE id = ${channelId}
          `.pipe(Effect.mapError(toOpError("Failed to update channel auto-archive hours")));
          return { ...existing, autoArchiveAfterHours: normalized, updatedAt: now };
        });

    const autoArchiveInactiveAgentDms: ChannelOrchestratorServiceShape["autoArchiveInactiveAgentDms"] =
      (nowIso) =>
        Effect.gen(function* () {
          const effectiveNowIso = nowIso ?? new Date().toISOString();
          const nowMs = Date.parse(effectiveNowIso);
          if (!Number.isFinite(nowMs)) return [];
          const rows = yield* sql<{
            readonly id: string;
            readonly auto_archive_after_hours: number;
            readonly last_activity_at: string;
          }>`
            SELECT
              c.id,
              c.auto_archive_after_hours,
              COALESCE(
                (SELECT MAX(m.created_at) FROM j3_messages m WHERE m.channel_id = c.id),
                c.updated_at
              ) AS last_activity_at
            FROM j3_channels c
            WHERE c.kind = 'agent_dm'
              AND c.archived_at IS NULL
              AND c.auto_archive_after_hours IS NOT NULL
              AND c.auto_archive_after_hours > 0
          `.pipe(Effect.mapError(toOpError("Failed to query inactive agent DMs")));

          const archivedIds: Array<string> = [];
          for (const row of rows) {
            const lastMs = Date.parse(row.last_activity_at);
            const thresholdMs = row.auto_archive_after_hours * 3_600_000;
            if (!Number.isFinite(lastMs) || nowMs - lastMs < thresholdMs) continue;
            yield* sql`
              UPDATE j3_channels
              SET archived_at = ${effectiveNowIso}, updated_at = ${effectiveNowIso}
              WHERE id = ${row.id}
            `.pipe(Effect.mapError(toOpError("Failed to auto-archive inactive agent DM")));
            archivedIds.push(row.id);
          }
          return archivedIds;
        });

    return {
      listChannels,
      getChannel,
      createChannel,
      listMembers,
      addMember,
      joinChannel,
      joinChannelAsUser,
      listMessages,
      postMessage,
      broadcastWhisper,
      spawnSubchat,
      compileAgentDelta,
      advanceAgentCursor,
      updateDelegationPolicy,
      selfRenameChannel,
      moveChannelProject,
      setChannelArchived,
      setChannelAutoArchiveHours,
      autoArchiveInactiveAgentDms,
    };
  }),
);
