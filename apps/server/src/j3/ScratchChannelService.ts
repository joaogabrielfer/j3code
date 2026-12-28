// oxlint-disable effecttsgo/deterministic-keys effecttsgo/node-builtin-import effecttsgo/global-date-in-effect effecttsgo/effect-fn-opportunity t3code/prefer-effect-fn -- Pre-existing J3 Phase 1 service; incremental cleanup tracked separately.
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import {
  J3OperationError,
  type J3CreateScratchInput,
  type J3PostScratchMessageInput,
  type J3PromoteScratchInput,
  type J3PromoteScratchResult,
  type J3ScratchChannel,
  type J3ScratchMessage,
} from "@t3tools/contracts";

import { J3Database } from "./persistence/J3Database.ts";

export interface ScratchChannelServiceShape {
  readonly listScratchChannels: () => Effect.Effect<
    ReadonlyArray<J3ScratchChannel>,
    J3OperationError
  >;
  readonly createScratchChannel: (
    input: J3CreateScratchInput,
  ) => Effect.Effect<J3ScratchChannel, J3OperationError>;
  readonly listMessages: (
    channelId: string,
  ) => Effect.Effect<ReadonlyArray<J3ScratchMessage>, J3OperationError>;
  readonly postMessage: (
    input: J3PostScratchMessageInput,
  ) => Effect.Effect<J3ScratchMessage, J3OperationError>;
  readonly promoteScratchChannel: (
    input: J3PromoteScratchInput,
    options?: { readonly defaultProjectsDirectory?: string },
  ) => Effect.Effect<J3PromoteScratchResult, J3OperationError>;
  readonly deleteScratchChannel: (channelId: string) => Effect.Effect<void, J3OperationError>;
}

export class ScratchChannelService extends Context.Service<
  ScratchChannelService,
  ScratchChannelServiceShape
>()("j3/ScratchChannelService") {}

interface ChannelRow {
  readonly id: string;
  readonly kind: "direct" | "group" | "subagent" | "scratch";
  readonly title: string;
  readonly project_id: string | null;
  readonly t3_thread_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface MessageRow {
  readonly id: string;
  readonly seq: number;
  readonly channel_id: string;
  readonly sender_kind: "user" | "agent" | "system";
  readonly sender_id: string;
  readonly body: string;
  readonly delivery_mode: "ambient" | "ping" | "whisper";
  readonly created_at: string;
}

const mapChannelRow = (row: ChannelRow): J3ScratchChannel => ({
  id: row.id,
  kind: row.kind,
  title: row.title,
  projectId: row.project_id,
  t3ThreadId: row.t3_thread_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const mapMessageRow = (row: MessageRow): J3ScratchMessage => ({
  id: row.id,
  seq: row.seq,
  channelId: row.channel_id,
  senderKind: row.sender_kind,
  senderId: row.sender_id,
  body: row.body,
  deliveryMode: row.delivery_mode,
  createdAt: row.created_at,
});

const expandHome = (rawPath: string): string => {
  if (rawPath === "~") return NodeOS.homedir();
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return NodePath.join(NodeOS.homedir(), rawPath.slice(2));
  }
  return rawPath;
};

export const resolvePromotedProjectPath = (
  projectPath: string | undefined,
  defaultProjectsDirectory: string | undefined,
): string | null => {
  const trimmed = projectPath?.trim() ?? "";
  if (!trimmed) return null;
  const expanded = expandHome(trimmed);
  if (NodePath.isAbsolute(expanded)) return expanded;
  const base = defaultProjectsDirectory?.trim() ?? "";
  if (!base) return NodePath.resolve(expanded);
  return NodePath.join(expandHome(base), expanded);
};

const toOpError = (prefix: string) => (cause: unknown) =>
  new J3OperationError({
    message: `${prefix}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

export const layer = Layer.effect(
  ScratchChannelService,
  Effect.gen(function* () {
    const { sql } = yield* J3Database;
    const fs = yield* FileSystem.FileSystem;

    const listScratchChannels: ScratchChannelServiceShape["listScratchChannels"] = () =>
      sql<ChannelRow>`
        SELECT id, kind, title, project_id, t3_thread_id, created_at, updated_at
        FROM j3_channels
        WHERE kind = 'scratch'
        ORDER BY updated_at DESC
      `.pipe(
        Effect.map((rows) => rows.map(mapChannelRow)),
        Effect.mapError(toOpError("Failed to list scratch channels")),
      );

    const createScratchChannel: ScratchChannelServiceShape["createScratchChannel"] = (input) =>
      Effect.gen(function* () {
        const id = `scratch_${NodeCrypto.randomUUID().slice(0, 12)}`;
        const now = new Date().toISOString();
        const title = input.title?.trim() || "Quick Side-Chat";
        yield* sql`
          INSERT INTO j3_channels (
            id, kind, parent_channel_id, t3_thread_id, project_id,
            title, ping_by_default, user_joined, default_agent_id,
            max_agent_hops, memory_tree_id, created_at, updated_at
          ) VALUES (
            ${id}, 'scratch', NULL, NULL, NULL,
            ${title}, 1, 1, NULL,
            5, NULL, ${now}, ${now}
          )
        `.pipe(Effect.mapError(toOpError("Failed to create scratch channel")));

        return {
          id,
          kind: "scratch" as const,
          title,
          projectId: null,
          t3ThreadId: null,
          createdAt: now,
          updatedAt: now,
        };
      });

    const requireScratchChannel = Effect.fn("ScratchChannelService.requireScratchChannel")(
      function* (channelId: string) {
        const rows = yield* sql<{ readonly id: string; readonly kind: string }>`
          SELECT id, kind FROM j3_channels WHERE id = ${channelId} LIMIT 1
        `.pipe(Effect.mapError(toOpError("Failed to load scratch channel")));
        const row = rows[0];
        if (!row) {
          return yield* new J3OperationError({
            message: `Scratch channel not found: ${channelId}`,
          });
        }
        if (row.kind !== "scratch") {
          return yield* new J3OperationError({
            message: `Channel is not a scratch channel: ${channelId}`,
          });
        }
        return row;
      },
    );

    const listMessages: ScratchChannelServiceShape["listMessages"] = (channelId) =>
      sql<MessageRow>`
        SELECT id, seq, channel_id, sender_kind, sender_id, body, delivery_mode, created_at
        FROM j3_messages
        WHERE channel_id = ${channelId}
        ORDER BY seq ASC
      `.pipe(
        Effect.map((rows) => rows.map(mapMessageRow)),
        Effect.mapError(toOpError("Failed to list scratch messages")),
      );

    const postMessage: ScratchChannelServiceShape["postMessage"] = (input) =>
      Effect.gen(function* () {
        yield* requireScratchChannel(input.channelId);
        const id = `msg_${NodeCrypto.randomUUID().slice(0, 12)}`;
        const now = new Date().toISOString();
        const senderKind = input.senderKind ?? "user";
        const senderId = input.senderId ?? "user";

        yield* sql`
          INSERT INTO j3_messages (
            id, seq, channel_id, sender_kind, sender_id, body,
            delivery_mode, target_agent_ids_json, visible_to_json,
            broadcasted_at, hop_count, collapsed_into_ref, created_at
          )
          SELECT
            ${id}, COALESCE(MAX(seq), 0) + 1, ${input.channelId}, ${senderKind}, ${senderId}, ${input.body},
            'ping', '[]', NULL,
            NULL, 0, NULL, ${now}
          FROM j3_messages
          WHERE channel_id = ${input.channelId}
        `.pipe(Effect.mapError(toOpError("Failed to insert scratch message")));

        const seqRows = yield* sql<{ readonly seq: number }>`
          SELECT seq FROM j3_messages WHERE id = ${id} LIMIT 1
        `.pipe(Effect.mapError(toOpError("Failed to read inserted scratch message sequence")));
        const nextSeq = seqRows[0]?.seq ?? 1;

        yield* sql`
          UPDATE j3_channels SET updated_at = ${now} WHERE id = ${input.channelId}
        `.pipe(Effect.mapError(toOpError("Failed to bump scratch channel timestamp")));

        return {
          id,
          seq: nextSeq,
          channelId: input.channelId,
          senderKind,
          senderId,
          body: input.body,
          deliveryMode: "ping" as const,
          createdAt: now,
        };
      });

    const promoteScratchChannel: ScratchChannelServiceShape["promoteScratchChannel"] = (
      input,
      options,
    ) =>
      Effect.gen(function* () {
        const existingRows = yield* sql<ChannelRow>`
          SELECT id, kind, title, project_id, t3_thread_id, created_at, updated_at
          FROM j3_channels
          WHERE id = ${input.channelId}
        `.pipe(Effect.mapError(toOpError("Failed to load scratch channel")));
        const existing = existingRows[0];
        if (!existing) {
          return yield* new J3OperationError({
            message: `Scratch channel not found: ${input.channelId}`,
          });
        }
        if (existing.kind !== "scratch") {
          return yield* new J3OperationError({
            message: `Channel is not a scratch channel: ${input.channelId}`,
          });
        }

        const resolvedProjectPath = resolvePromotedProjectPath(
          input.projectPath,
          options?.defaultProjectsDirectory,
        );
        if (resolvedProjectPath) {
          yield* fs
            .makeDirectory(resolvedProjectPath, { recursive: true })
            .pipe(Effect.mapError(toOpError("Failed to create promoted project directory")));
        }

        const now = new Date().toISOString();
        const nextTitle = input.title?.trim() || existing.title;
        const nextProjectId = input.projectId ?? existing.project_id;
        const nextThreadId = input.t3ThreadId ?? existing.t3_thread_id;

        yield* sql`
          UPDATE j3_channels
          SET kind = 'direct',
              title = ${nextTitle},
              project_id = ${nextProjectId},
              t3_thread_id = ${nextThreadId},
              updated_at = ${now}
          WHERE id = ${input.channelId}
        `.pipe(Effect.mapError(toOpError("Failed to promote scratch channel")));

        return {
          channel: {
            id: existing.id,
            kind: "direct" as const,
            title: nextTitle,
            projectId: nextProjectId,
            t3ThreadId: nextThreadId,
            createdAt: existing.created_at,
            updatedAt: now,
          },
          resolvedProjectPath,
        };
      });

    const deleteScratchChannel: ScratchChannelServiceShape["deleteScratchChannel"] = (channelId) =>
      Effect.gen(function* () {
        yield* requireScratchChannel(channelId);
        yield* Effect.gen(function* () {
          yield* sql`DELETE FROM j3_messages WHERE channel_id = ${channelId}`;
          yield* sql`DELETE FROM j3_channels WHERE id = ${channelId}`;
        }).pipe(
          sql.withTransaction,
          Effect.mapError(toOpError("Failed to delete scratch channel")),
        );
      });

    return {
      listScratchChannels,
      createScratchChannel,
      listMessages,
      postMessage,
      promoteScratchChannel,
      deleteScratchChannel,
    };
  }),
);
