// oxlint-disable effecttsgo/any-unknown-in-error-context effecttsgo/deterministic-keys effecttsgo/node-builtin-import effecttsgo/global-date effecttsgo/global-date-in-effect effecttsgo/effect-fn-opportunity t3code/prefer-effect-fn effecttsgo/redundant-map-error -- Pre-existing J3 Phase 1 service plus opaque caller dispatch errors; incremental cleanup tracked separately.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import {
  J3OperationError,
  type J3EnqueueUsageResetInput,
  type J3QueuedMessage,
  type J3QueuedMessageStatus,
  type J3UpdateQueuedMessageInput,
} from "@t3tools/contracts";

import { J3Database } from "./persistence/J3Database.ts";

/** Safety jitter buffer added after a provider's reported usage reset timestamp. */
export const USAGE_RESET_JITTER_MS = 60_000;
/** Default delay if no reset timestamp is available. */
export const DEFAULT_USAGE_RESET_DELAY_MS = 5 * 60_000;
export const MAX_USAGE_RESET_RETRIES = 3;
export const USAGE_RESET_POLL_INTERVAL_MS = 30_000;

export interface PollDueOptions {
  readonly now?: Date;
  readonly resolveGitHead?: (cwd: string) => Promise<string | null>;
}

export interface DrainDueMessagesOptions {
  readonly now?: Date;
  readonly readGitHeadSha?: (cwd: string) => Effect.Effect<string | null>;
}

export interface DrainDueMessagesResult {
  readonly sent: number;
  readonly pausedDrift: number;
  readonly failed: number;
}

export interface UsageResetQueueServiceShape {
  readonly list: (filter?: {
    readonly channelId?: string;
    readonly status?: J3QueuedMessageStatus;
  }) => Effect.Effect<ReadonlyArray<J3QueuedMessage>, J3OperationError>;
  readonly enqueue: (
    input: J3EnqueueUsageResetInput,
    options?: {
      readonly now?: Date;
      readonly resolveGitHead?: (cwd: string) => Promise<string | null>;
    },
  ) => Effect.Effect<J3QueuedMessage, J3OperationError>;
  readonly update: (
    input: J3UpdateQueuedMessageInput,
  ) => Effect.Effect<J3QueuedMessage, J3OperationError>;
  readonly markSendNow: (
    id: string,
    now?: Date,
  ) => Effect.Effect<J3QueuedMessage, J3OperationError>;
  readonly cancel: (id: string) => Effect.Effect<J3QueuedMessage, J3OperationError>;
  readonly remove: (id: string) => Effect.Effect<void, J3OperationError>;
  readonly pollDueMessages: (
    options?: PollDueOptions,
  ) => Effect.Effect<ReadonlyArray<J3QueuedMessage>, J3OperationError>;
  readonly markSent: (id: string) => Effect.Effect<void, J3OperationError>;
  readonly recordRetryFailure: (
    id: string,
    errorMessage: string,
    now?: Date,
  ) => Effect.Effect<J3QueuedMessage, J3OperationError>;
  readonly drainDueMessages: (
    dispatch: (item: J3QueuedMessage) => Effect.Effect<void, unknown>,
    options?: DrainDueMessagesOptions,
  ) => Effect.Effect<DrainDueMessagesResult, J3OperationError>;
  readonly startPoller: (
    dispatch: (item: J3QueuedMessage) => Effect.Effect<void, unknown>,
    options?: DrainDueMessagesOptions,
  ) => Effect.Effect<void, never, Scope.Scope>;
}

export class UsageResetQueueService extends Context.Service<
  UsageResetQueueService,
  UsageResetQueueServiceShape
>()("j3/UsageResetQueueService") {}

interface QueuedMessageRow {
  readonly id: string;
  readonly channel_id: string;
  readonly thread_id: string | null;
  readonly provider_instance_id: string;
  readonly payload_json: string;
  readonly git_head_sha: string | null;
  readonly workspace_cwd: string | null;
  readonly send_after: string | null;
  readonly retry_count: number;
  readonly last_error: string | null;
  readonly status: J3QueuedMessageStatus;
  readonly created_at: string;
  readonly updated_at: string;
}

const mapRow = (row: QueuedMessageRow): J3QueuedMessage => ({
  id: row.id,
  channelId: row.channel_id,
  threadId: row.thread_id,
  providerInstanceId: row.provider_instance_id,
  payloadJson: row.payload_json,
  gitHeadSha: row.git_head_sha,
  workspaceCwd: row.workspace_cwd,
  sendAfter: row.send_after,
  retryCount: row.retry_count,
  lastError: row.last_error,
  status: row.status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const defaultResolveGitHead = (cwd: string): Promise<string | null> =>
  new Promise((resolve) => {
    NodeChildProcess.execFile(
      "git",
      ["rev-parse", "HEAD"],
      { cwd, timeout: 3_000 },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        const sha = stdout.trim();
        resolve(sha.length > 0 ? sha : null);
      },
    );
  });

const defaultReadGitHeadSha = (cwd: string): Effect.Effect<string | null> =>
  Effect.promise(() => defaultResolveGitHead(cwd));

const computeBufferedSendAfter = (resetAt: string | undefined, now: Date): string => {
  if (resetAt) {
    const parsed = Date.parse(resetAt);
    if (!Number.isNaN(parsed)) {
      return new Date(Math.max(parsed, now.getTime()) + USAGE_RESET_JITTER_MS).toISOString();
    }
  }
  return new Date(now.getTime() + DEFAULT_USAGE_RESET_DELAY_MS).toISOString();
};

const toOpError = (prefix: string) => (cause: unknown) =>
  new J3OperationError({
    message: `${prefix}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

export const layer = Layer.effect(
  UsageResetQueueService,
  Effect.gen(function* () {
    const { sql } = yield* J3Database;

    const getById = (id: string) =>
      Effect.gen(function* () {
        const rows = yield* sql<QueuedMessageRow>`
          SELECT * FROM j3_queued_messages WHERE id = ${id}
        `.pipe(Effect.mapError(toOpError("Failed to read queued message")));
        const row = rows[0];
        if (!row) {
          return yield* new J3OperationError({ message: `Queued message not found: ${id}` });
        }
        return mapRow(row);
      });

    const list: UsageResetQueueServiceShape["list"] = (filter) =>
      Effect.gen(function* () {
        const rows =
          filter?.channelId && filter?.status
            ? yield* sql<QueuedMessageRow>`
                SELECT * FROM j3_queued_messages
                WHERE channel_id = ${filter.channelId} AND status = ${filter.status}
                ORDER BY created_at ASC
              `.pipe(Effect.mapError(toOpError("Failed to list queued messages")))
            : filter?.channelId
              ? yield* sql<QueuedMessageRow>`
                  SELECT * FROM j3_queued_messages
                  WHERE channel_id = ${filter.channelId}
                  ORDER BY created_at ASC
                `.pipe(Effect.mapError(toOpError("Failed to list queued messages")))
              : filter?.status
                ? yield* sql<QueuedMessageRow>`
                    SELECT * FROM j3_queued_messages
                    WHERE status = ${filter.status}
                    ORDER BY created_at ASC
                  `.pipe(Effect.mapError(toOpError("Failed to list queued messages")))
                : yield* sql<QueuedMessageRow>`
                    SELECT * FROM j3_queued_messages
                    ORDER BY created_at ASC
                  `.pipe(Effect.mapError(toOpError("Failed to list queued messages")));
        return rows.map(mapRow);
      });

    const enqueue: UsageResetQueueServiceShape["enqueue"] = (input, options) =>
      Effect.gen(function* () {
        const now = options?.now ?? new Date();
        const nowIso = now.toISOString();
        const id = `qmsg_${NodeCrypto.randomUUID().slice(0, 12)}`;
        const cwd = input.workspaceCwd?.trim() || null;
        const resolveHead = options?.resolveGitHead ?? defaultResolveGitHead;
        const gitHeadSha = cwd ? yield* Effect.promise(() => resolveHead(cwd)) : null;
        const sendAfter = computeBufferedSendAfter(input.resetAt, now);

        yield* sql`
          INSERT INTO j3_queued_messages (
            id, channel_id, thread_id, provider_instance_id, payload_json,
            git_head_sha, workspace_cwd, send_after, retry_count,
            last_error, status, created_at, updated_at
          ) VALUES (
            ${id}, ${input.channelId}, ${input.threadId ?? null}, ${input.providerInstanceId},
            ${input.payloadJson}, ${gitHeadSha}, ${cwd}, ${sendAfter}, 0,
            NULL, 'waiting', ${nowIso}, ${nowIso}
          )
        `.pipe(Effect.mapError(toOpError("Failed to enqueue usage-reset message")));

        return {
          id,
          channelId: input.channelId,
          threadId: input.threadId ?? null,
          providerInstanceId: input.providerInstanceId,
          payloadJson: input.payloadJson,
          gitHeadSha,
          workspaceCwd: cwd,
          sendAfter,
          retryCount: 0,
          lastError: null,
          status: "waiting" as const,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
      });

    const update: UsageResetQueueServiceShape["update"] = (input) =>
      Effect.gen(function* () {
        const existing = yield* getById(input.id);
        const nowIso = new Date().toISOString();
        const nextPayload = input.payloadJson ?? existing.payloadJson;
        const nextSendAfter = input.sendAfter !== undefined ? input.sendAfter : existing.sendAfter;
        const nextStatus = input.status ?? existing.status;

        yield* sql`
          UPDATE j3_queued_messages
          SET payload_json = ${nextPayload},
              send_after = ${nextSendAfter},
              status = ${nextStatus},
              updated_at = ${nowIso}
          WHERE id = ${input.id}
        `.pipe(Effect.mapError(toOpError("Failed to update queued message")));

        return {
          ...existing,
          payloadJson: nextPayload,
          sendAfter: nextSendAfter,
          status: nextStatus,
          updatedAt: nowIso,
        };
      });

    const markSendNow: UsageResetQueueServiceShape["markSendNow"] = (id, now) =>
      update({
        id,
        sendAfter: (now ?? new Date()).toISOString(),
        status: "waiting",
      });

    const cancel: UsageResetQueueServiceShape["cancel"] = (id) =>
      update({ id, status: "cancelled" });

    const remove: UsageResetQueueServiceShape["remove"] = (id) =>
      sql`DELETE FROM j3_queued_messages WHERE id = ${id}`.pipe(
        Effect.asVoid,
        Effect.mapError(toOpError("Failed to remove queued message")),
      );

    const markPausedDrift = (
      id: string,
      gitHeadSha: string,
      currentHead: string,
      nowIso: string,
    ) => {
      const driftMessage = `git HEAD changed (${gitHeadSha.slice(0, 7)} -> ${currentHead.slice(0, 7)}) since message was queued`;
      return sql`
        UPDATE j3_queued_messages
        SET status = 'paused_drift',
            last_error = ${driftMessage},
            updated_at = ${nowIso}
        WHERE id = ${id}
      `.pipe(Effect.asVoid, Effect.mapError(toOpError("Failed to mark queued message drifted")));
    };

    const pollDueMessages: UsageResetQueueServiceShape["pollDueMessages"] = (options) =>
      Effect.gen(function* () {
        const now = options?.now ?? new Date();
        const nowIso = now.toISOString();
        const resolveHead = options?.resolveGitHead ?? defaultResolveGitHead;

        const dueRows = yield* sql<QueuedMessageRow>`
          SELECT * FROM j3_queued_messages
          WHERE status = 'waiting'
            AND (send_after IS NULL OR send_after <= ${nowIso})
          ORDER BY send_after ASC, created_at ASC
        `.pipe(Effect.mapError(toOpError("Failed to poll due queued messages")));

        const ready: Array<J3QueuedMessage> = [];
        for (const row of dueRows) {
          if (row.git_head_sha && row.workspace_cwd) {
            const currentHead = yield* Effect.promise(() => resolveHead(row.workspace_cwd!));
            if (currentHead && currentHead !== row.git_head_sha) {
              yield* markPausedDrift(row.id, row.git_head_sha, currentHead, nowIso);
              continue;
            }
          }
          ready.push(mapRow(row));
        }

        return ready;
      });

    const markSent: UsageResetQueueServiceShape["markSent"] = (id) =>
      sql`
        UPDATE j3_queued_messages
        SET status = 'sent', last_error = NULL, updated_at = ${new Date().toISOString()}
        WHERE id = ${id}
      `.pipe(Effect.asVoid, Effect.mapError(toOpError("Failed to mark queued message sent")));

    const recordRetryFailure: UsageResetQueueServiceShape["recordRetryFailure"] = (
      id,
      errorMessage,
      now,
    ) =>
      Effect.gen(function* () {
        const existing = yield* getById(id);
        const ts = now ?? new Date();
        const nowIso = ts.toISOString();
        const nextRetry = existing.retryCount + 1;

        if (nextRetry > MAX_USAGE_RESET_RETRIES) {
          yield* sql`
            UPDATE j3_queued_messages
            SET retry_count = ${nextRetry},
                last_error = ${errorMessage},
                status = 'cancelled',
                updated_at = ${nowIso}
            WHERE id = ${id}
          `.pipe(Effect.mapError(toOpError("Failed to cancel exhausted queued message")));
          return {
            ...existing,
            retryCount: nextRetry,
            lastError: errorMessage,
            status: "cancelled" as const,
            updatedAt: nowIso,
          };
        }

        const backoffMs = USAGE_RESET_JITTER_MS * 2 ** (nextRetry - 1);
        const nextSendAfter = new Date(ts.getTime() + backoffMs).toISOString();
        yield* sql`
          UPDATE j3_queued_messages
          SET retry_count = ${nextRetry},
              last_error = ${errorMessage},
              send_after = ${nextSendAfter},
              status = 'waiting',
              updated_at = ${nowIso}
          WHERE id = ${id}
        `.pipe(Effect.mapError(toOpError("Failed to reschedule queued message")));

        return {
          ...existing,
          retryCount: nextRetry,
          lastError: errorMessage,
          sendAfter: nextSendAfter,
          status: "waiting" as const,
          updatedAt: nowIso,
        };
      });

    const drainDueMessages: UsageResetQueueServiceShape["drainDueMessages"] = Effect.fn(
      "UsageResetQueueService.drainDueMessages",
    )(function* (dispatch, options) {
      const now = options?.now ?? new Date();
      const nowIso = now.toISOString();
      const readGitHeadSha = options?.readGitHeadSha ?? defaultReadGitHeadSha;
      const dueItems = yield* pollDueMessages({
        now,
        // Drain performs its own drift check so paused items can be counted accurately.
        resolveGitHead: async () => null,
      });

      let sent = 0;
      let pausedDrift = 0;
      let failed = 0;

      for (const item of dueItems) {
        if (item.gitHeadSha && item.workspaceCwd) {
          const currentHead = yield* readGitHeadSha(item.workspaceCwd);
          if (currentHead && currentHead !== item.gitHeadSha) {
            yield* markPausedDrift(item.id, item.gitHeadSha, currentHead, nowIso);
            pausedDrift += 1;
            continue;
          }
        }

        const failure = yield* dispatch(item).pipe(
          Effect.as<string | null>(null),
          Effect.catchCause((cause) => Effect.succeed(Cause.pretty(cause))),
        );
        if (failure === null) {
          yield* markSent(item.id);
          sent += 1;
        } else {
          yield* recordRetryFailure(item.id, failure, now);
          failed += 1;
        }
      }

      return { sent, pausedDrift, failed };
    });

    const startPoller: UsageResetQueueServiceShape["startPoller"] = (dispatch, options) =>
      Effect.forkScoped(
        drainDueMessages(dispatch, options).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Usage reset queue drain failed", { cause }),
          ),
          Effect.repeat(Schedule.spaced(Duration.millis(USAGE_RESET_POLL_INTERVAL_MS))),
        ),
      ).pipe(Effect.asVoid);

    return {
      list,
      enqueue,
      update,
      markSendNow,
      cancel,
      remove,
      pollDueMessages,
      markSent,
      recordRetryFailure,
      drainDueMessages,
      startPoller,
    };
  }),
);
