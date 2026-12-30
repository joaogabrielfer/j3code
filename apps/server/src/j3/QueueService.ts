// oxlint-disable effecttsgo/deterministic-keys effecttsgo/global-date-in-effect effecttsgo/effect-fn-opportunity t3code/prefer-effect-fn -- Pre-existing J3 Phase 1 service; incremental cleanup tracked separately.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  J3OperationError,
  type J3CreateQueueTaskInput,
  type J3QueueTask,
  type J3QueueTaskStatus,
  type J3UpdateQueueTaskInput,
} from "@t3tools/contracts";

import { InboxActivityService } from "./InboxActivityService.ts";
import { J3Database } from "./persistence/J3Database.ts";

export interface QueueServiceShape {
  readonly listTasks: (
    channelId?: string,
    status?: J3QueueTaskStatus,
  ) => Effect.Effect<ReadonlyArray<J3QueueTask>, J3OperationError>;
  readonly getTask: (id: number) => Effect.Effect<J3QueueTask | null, J3OperationError>;
  readonly addTask: (input: J3CreateQueueTaskInput) => Effect.Effect<J3QueueTask, J3OperationError>;
  readonly claimTask: (id: number, agentId: string) => Effect.Effect<J3QueueTask, J3OperationError>;
  readonly updateTask: (
    input: J3UpdateQueueTaskInput,
  ) => Effect.Effect<J3QueueTask, J3OperationError>;
  readonly removeTask: (id: number) => Effect.Effect<void, J3OperationError>;
}

export class QueueService extends Context.Service<QueueService, QueueServiceShape>()(
  "j3/QueueService",
) {}

interface QueueTaskRow {
  readonly id: number;
  readonly channel_id: string;
  readonly title: string;
  readonly details: string | null;
  readonly status: J3QueueTaskStatus;
  readonly assignee_agent_id: string | null;
  readonly priority: number;
  readonly ref_uri: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

const mapQueueTaskRow = (row: QueueTaskRow): J3QueueTask => ({
  id: row.id,
  channelId: row.channel_id,
  title: row.title,
  details: row.details,
  status: row.status,
  assigneeAgentId: row.assignee_agent_id,
  priority: row.priority,
  refUri: row.ref_uri,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toOpError = (prefix: string) => (cause: unknown) =>
  new J3OperationError({
    message: `${prefix}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

export const layer = Layer.effect(
  QueueService,
  Effect.gen(function* () {
    const { sql } = yield* J3Database;
    const activity = yield* InboxActivityService;

    const getTask: QueueServiceShape["getTask"] = (id) =>
      sql<QueueTaskRow>`
        SELECT * FROM j3_queue_tasks WHERE id = ${id} LIMIT 1
      `.pipe(
        Effect.map((rows) => (rows[0] ? mapQueueTaskRow(rows[0]) : null)),
        Effect.mapError(toOpError("Failed to get queue task")),
      );

    const listTasks: QueueServiceShape["listTasks"] = (channelId, status) =>
      Effect.gen(function* () {
        const channelFilter = channelId ?? null;
        const statusFilter = status ?? null;
        const rows = yield* sql<QueueTaskRow>`
          SELECT * FROM j3_queue_tasks
          WHERE (${channelFilter} IS NULL OR channel_id = ${channelFilter})
            AND (${statusFilter} IS NULL OR status = ${statusFilter})
          ORDER BY priority DESC, id ASC
        `.pipe(Effect.mapError(toOpError("Failed to list queue tasks")));
        return rows.map(mapQueueTaskRow);
      });

    const addTask: QueueServiceShape["addTask"] = (input) =>
      Effect.gen(function* () {
        const now = new Date().toISOString();
        const details = input.details ?? null;
        const assigneeAgentId = input.assigneeAgentId ?? null;
        const priority = input.priority ?? 0;
        const refUri = input.refUri ?? null;

        const inserted = yield* sql<{ readonly id: number }>`
          INSERT INTO j3_queue_tasks (
            channel_id, title, details, status, assignee_agent_id, priority, ref_uri,
            created_at, updated_at
          ) VALUES (
            ${input.channelId}, ${input.title}, ${details}, 'todo', ${assigneeAgentId},
            ${priority}, ${refUri}, ${now}, ${now}
          )
          RETURNING id
        `.pipe(Effect.mapError(toOpError("Failed to create queue task")));

        const insertedRow = inserted[0];
        if (!insertedRow) {
          return yield* new J3OperationError({ message: "Failed to create queue task" });
        }

        yield* activity.recordActivity({
          channelId: input.channelId,
          actor: "j3",
          eventType: "queue_task_added",
          summary: `Added queue task "${input.title}"`,
          refUri: `task:${insertedRow.id}`,
        });

        return {
          id: insertedRow.id,
          channelId: input.channelId,
          title: input.title,
          details,
          status: "todo",
          assigneeAgentId,
          priority,
          refUri,
          createdAt: now,
          updatedAt: now,
        };
      });

    const claimTask: QueueServiceShape["claimTask"] = (id, agentId) =>
      Effect.gen(function* () {
        const existing = yield* getTask(id);
        if (!existing) {
          return yield* new J3OperationError({ message: `Queue task not found: ${id}` });
        }
        if (existing.status === "done") {
          return yield* new J3OperationError({
            message: `Queue task ${id} is already done and cannot be claimed`,
          });
        }
        if (existing.status === "claimed" && existing.assigneeAgentId !== agentId) {
          return yield* new J3OperationError({
            message: `Queue task ${id} is already claimed by ${existing.assigneeAgentId ?? "another agent"}`,
          });
        }

        const now = new Date().toISOString();
        const updatedRows = yield* sql<QueueTaskRow>`
          UPDATE j3_queue_tasks
          SET status = 'claimed',
              assignee_agent_id = ${agentId},
              updated_at = ${now}
          WHERE id = ${id}
            AND status <> 'done'
            AND (status <> 'claimed' OR assignee_agent_id = ${agentId})
          RETURNING *
        `.pipe(Effect.mapError(toOpError("Failed to claim queue task")));

        const updatedRow = updatedRows[0];
        if (!updatedRow) {
          const latest = yield* getTask(id);
          if (!latest) {
            return yield* new J3OperationError({ message: `Queue task not found: ${id}` });
          }
          if (latest.status === "done") {
            return yield* new J3OperationError({
              message: `Queue task ${id} is already done and cannot be claimed`,
            });
          }
          return yield* new J3OperationError({
            message: `Queue task ${id} is already claimed by ${latest.assigneeAgentId ?? "another agent"}`,
          });
        }

        const updated = mapQueueTaskRow(updatedRow);
        yield* activity.recordActivity({
          channelId: updated.channelId,
          actor: agentId,
          eventType: "queue_task_claimed",
          summary: `Claimed queue task "${updated.title}"`,
          refUri: `task:${updated.id}`,
        });
        return updated;
      });

    const updateTask: QueueServiceShape["updateTask"] = (input) =>
      Effect.gen(function* () {
        const existing = yield* getTask(input.id);
        if (!existing) {
          return yield* new J3OperationError({ message: `Queue task not found: ${input.id}` });
        }

        const nextTitle = input.title ?? existing.title;
        const nextDetails = input.details !== undefined ? input.details : existing.details;
        const nextStatus = input.status ?? existing.status;
        const nextAssignee =
          input.assigneeAgentId !== undefined ? input.assigneeAgentId : existing.assigneeAgentId;
        const nextPriority = input.priority ?? existing.priority;
        const nextRefUri = input.refUri !== undefined ? input.refUri : existing.refUri;
        const now = new Date().toISOString();

        yield* sql`
          UPDATE j3_queue_tasks
          SET title = ${nextTitle},
              details = ${nextDetails},
              status = ${nextStatus},
              assignee_agent_id = ${nextAssignee},
              priority = ${nextPriority},
              ref_uri = ${nextRefUri},
              updated_at = ${now}
          WHERE id = ${input.id}
        `.pipe(Effect.mapError(toOpError("Failed to update queue task")));

        const updated: J3QueueTask = {
          ...existing,
          title: nextTitle,
          details: nextDetails,
          status: nextStatus,
          assigneeAgentId: nextAssignee,
          priority: nextPriority,
          refUri: nextRefUri,
          updatedAt: now,
        };

        if (nextStatus !== existing.status && nextStatus === "done") {
          yield* activity.recordActivity({
            channelId: existing.channelId,
            actor: "j3",
            eventType: "queue_task_done",
            summary: `Completed queue task "${nextTitle}"`,
            refUri: `task:${existing.id}`,
          });
        }

        return updated;
      });

    const removeTask: QueueServiceShape["removeTask"] = (id) =>
      sql`
        DELETE FROM j3_queue_tasks WHERE id = ${id}
      `.pipe(Effect.asVoid, Effect.mapError(toOpError("Failed to remove queue task")));

    return {
      listTasks,
      getTask,
      addTask,
      claimTask,
      updateTask,
      removeTask,
    };
  }),
);
