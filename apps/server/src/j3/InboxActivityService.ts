// oxlint-disable effecttsgo/deterministic-keys effecttsgo/node-builtin-import effecttsgo/global-date-in-effect effecttsgo/effect-fn-opportunity t3code/prefer-effect-fn -- Pre-existing J3 Phase 1 service; incremental cleanup tracked separately.
import * as NodeCrypto from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  J3OperationError,
  type J3ActivityEvent,
  type J3CreateInboxItemInput,
  type J3InboxItem,
  type J3InboxStatus,
  type J3RecordActivityInput,
} from "@t3tools/contracts";

import { J3Database } from "./persistence/J3Database.ts";

export interface InboxActivityServiceShape {
  readonly listInbox: (
    status?: J3InboxStatus,
  ) => Effect.Effect<ReadonlyArray<J3InboxItem>, J3OperationError>;
  readonly getInboxItem: (id: string) => Effect.Effect<J3InboxItem | null, J3OperationError>;
  readonly pingUserInbox: (
    input: J3CreateInboxItemInput,
  ) => Effect.Effect<J3InboxItem, J3OperationError>;
  readonly setInboxStatus: (
    id: string,
    status: J3InboxStatus,
  ) => Effect.Effect<J3InboxItem, J3OperationError>;
  readonly listActivity: (
    limit?: number,
  ) => Effect.Effect<ReadonlyArray<J3ActivityEvent>, J3OperationError>;
  readonly recordActivity: (
    input: J3RecordActivityInput,
  ) => Effect.Effect<J3ActivityEvent, J3OperationError>;
}

export class InboxActivityService extends Context.Service<
  InboxActivityService,
  InboxActivityServiceShape
>()("j3/InboxActivityService") {}

interface InboxRow {
  readonly id: string;
  readonly channel_id: string;
  readonly message_id: string | null;
  readonly agent_id: string;
  readonly summary: string;
  readonly status: J3InboxStatus;
  readonly created_at: string;
}

interface ActivityRow {
  readonly id: string;
  readonly channel_id: string | null;
  readonly actor: string;
  readonly event_type: string;
  readonly summary: string;
  readonly ref_uri: string | null;
  readonly created_at: string;
}

const mapInboxRow = (row: InboxRow): J3InboxItem => ({
  id: row.id,
  channelId: row.channel_id,
  messageId: row.message_id,
  agentId: row.agent_id,
  summary: row.summary,
  status: row.status,
  createdAt: row.created_at,
});

const mapActivityRow = (row: ActivityRow): J3ActivityEvent => ({
  id: row.id,
  channelId: row.channel_id,
  actor: row.actor,
  eventType: row.event_type,
  summary: row.summary,
  refUri: row.ref_uri,
  createdAt: row.created_at,
});

const toOpError = (prefix: string) => (cause: unknown) =>
  new J3OperationError({
    message: `${prefix}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

export const layer = Layer.effect(
  InboxActivityService,
  Effect.gen(function* () {
    const { sql } = yield* J3Database;

    const listInbox: InboxActivityServiceShape["listInbox"] = (status) =>
      (status
        ? sql<InboxRow>`
            SELECT * FROM j3_inbox_items
            WHERE status = ${status}
            ORDER BY created_at DESC
          `
        : sql<InboxRow>`
            SELECT * FROM j3_inbox_items
            ORDER BY created_at DESC
          `
      ).pipe(
        Effect.map((rows) => rows.map(mapInboxRow)),
        Effect.mapError(toOpError("Failed to list inbox items")),
      );

    const getInboxItem: InboxActivityServiceShape["getInboxItem"] = (id) =>
      sql<InboxRow>`SELECT * FROM j3_inbox_items WHERE id = ${id} LIMIT 1`.pipe(
        Effect.map((rows) => (rows[0] ? mapInboxRow(rows[0]) : null)),
        Effect.mapError(toOpError("Failed to get inbox item")),
      );

    const pingUserInbox: InboxActivityServiceShape["pingUserInbox"] = (input) =>
      Effect.gen(function* () {
        const id = `inbox_${NodeCrypto.randomUUID().slice(0, 12)}`;
        const now = new Date().toISOString();
        yield* sql`
          INSERT INTO j3_inbox_items (
            id, channel_id, message_id, agent_id, summary, status, created_at
          ) VALUES (
            ${id}, ${input.channelId}, ${input.messageId ?? null},
            ${input.agentId}, ${input.summary}, 'unread', ${now}
          )
        `.pipe(Effect.mapError(toOpError("Failed to create inbox item")));

        return {
          id,
          channelId: input.channelId,
          messageId: input.messageId ?? null,
          agentId: input.agentId,
          summary: input.summary,
          status: "unread" as const,
          createdAt: now,
        };
      });

    const setInboxStatus: InboxActivityServiceShape["setInboxStatus"] = (id, status) =>
      Effect.gen(function* () {
        const existing = yield* getInboxItem(id);
        if (!existing) {
          return yield* new J3OperationError({ message: `Inbox item not found: ${id}` });
        }
        yield* sql`
          UPDATE j3_inbox_items SET status = ${status} WHERE id = ${id}
        `.pipe(Effect.mapError(toOpError("Failed to update inbox item status")));

        return { ...existing, status };
      });

    const listActivity: InboxActivityServiceShape["listActivity"] = (limit = 50) => {
      const clamped = Math.max(1, Math.min(200, Math.floor(limit)));
      return sql<ActivityRow>`
        SELECT * FROM j3_activity_events
        ORDER BY created_at DESC
        LIMIT ${clamped}
      `.pipe(
        Effect.map((rows) => rows.map(mapActivityRow)),
        Effect.mapError(toOpError("Failed to list activity events")),
      );
    };

    const recordActivity: InboxActivityServiceShape["recordActivity"] = (input) =>
      Effect.gen(function* () {
        const id = `act_${NodeCrypto.randomUUID().slice(0, 12)}`;
        const now = new Date().toISOString();
        yield* sql`
          INSERT INTO j3_activity_events (
            id, channel_id, actor, event_type, summary, ref_uri, created_at
          ) VALUES (
            ${id}, ${input.channelId ?? null}, ${input.actor},
            ${input.eventType}, ${input.summary}, ${input.refUri ?? null}, ${now}
          )
        `.pipe(Effect.mapError(toOpError("Failed to record activity event")));

        return {
          id,
          channelId: input.channelId ?? null,
          actor: input.actor,
          eventType: input.eventType,
          summary: input.summary,
          refUri: input.refUri ?? null,
          createdAt: now,
        };
      });

    return {
      listInbox,
      getInboxItem,
      pingUserInbox,
      setInboxStatus,
      listActivity,
      recordActivity,
    };
  }),
);
