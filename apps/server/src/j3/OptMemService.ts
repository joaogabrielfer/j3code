// oxlint-disable effecttsgo/deterministic-keys -- J3 services use the j3/ tag namespace required by this module.
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  J3OperationError,
  type J3OptMemEntry,
  type J3OptMemForgetInput,
  type J3OptMemNapInput,
  type J3OptMemNode,
  type J3OptMemNoteInput,
  type J3OptMemRecallInput,
  type J3OptMemWakeResult,
  type J3OptMemZoomInput,
} from "@t3tools/contracts";

import { J3Database } from "./persistence/J3Database.ts";

export interface OptMemSpan {
  readonly lo: number;
  readonly hi: number;
}

export interface OptMemZoomResult {
  readonly entries: ReadonlyArray<J3OptMemEntry>;
  readonly nodes: ReadonlyArray<J3OptMemNode>;
}

export interface OptMemServiceShape {
  readonly memoNote: (input: J3OptMemNoteInput) => Effect.Effect<J3OptMemEntry, J3OperationError>;
  readonly memoNap: (
    input: J3OptMemNapInput,
  ) => Effect.Effect<ReadonlyArray<J3OptMemNode>, J3OperationError>;
  readonly memoWake: (
    treeId: string,
    recentCount?: number,
  ) => Effect.Effect<J3OptMemWakeResult, J3OperationError>;
  readonly memoRecall: (
    input: J3OptMemRecallInput,
  ) => Effect.Effect<ReadonlyArray<J3OptMemEntry>, J3OperationError>;
  readonly memoZoom: (
    input: J3OptMemZoomInput,
  ) => Effect.Effect<OptMemZoomResult, J3OperationError>;
  readonly memoForget: (input: J3OptMemForgetInput) => Effect.Effect<number, J3OperationError>;
  readonly listNodes: (
    treeId: string,
  ) => Effect.Effect<ReadonlyArray<J3OptMemNode>, J3OperationError>;
  readonly exportLog: (treeId: string) => Effect.Effect<string, J3OperationError>;
}

export class OptMemService extends Context.Service<OptMemService, OptMemServiceShape>()(
  "j3/OptMemService",
) {}

interface EntryRow {
  readonly id: number;
  readonly tree_id: string;
  readonly idx: number;
  readonly author: string;
  readonly content: string;
  readonly created_at: string;
}

interface NodeRow {
  readonly tree_id: string;
  readonly lo: number;
  readonly hi: number;
  readonly summary: string;
  readonly stale: number;
  readonly updated_at: string;
}

const mapEntryRow = (row: EntryRow): J3OptMemEntry => ({
  id: row.id,
  treeId: row.tree_id,
  idx: row.idx,
  author: row.author,
  content: row.content,
  createdAt: row.created_at,
});

const mapNodeRow = (row: NodeRow): J3OptMemNode => ({
  treeId: row.tree_id,
  lo: row.lo,
  hi: row.hi,
  summary: row.summary,
  stale: row.stale !== 0,
  updatedAt: row.updated_at,
});

const toOpError = (prefix: string) => (cause: unknown) =>
  new J3OperationError({
    message: `${prefix}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

const isPowerOfTwo = (value: number): boolean => value > 0 && (value & (value - 1)) === 0;

const spanKey = (lo: number, hi: number): string => `${lo}:${hi}`;

export function computePendingNapSpans(
  totalEntries: number,
  existingNodes: ReadonlyArray<J3OptMemNode>,
): ReadonlyArray<OptMemSpan> {
  const existing = new Map<string, boolean>();
  const freshNodes: Array<J3OptMemNode> = [];
  for (const node of existingNodes) {
    existing.set(spanKey(node.lo, node.hi), node.stale);
    if (!node.stale) freshNodes.push(node);
  }

  const pending: OptMemSpan[] = [];
  for (let size = 2; size <= totalEntries; size *= 2) {
    for (let lo = 0; lo + size <= totalEntries; lo += size) {
      const hi = lo + size - 1;
      const stale = existing.get(spanKey(lo, hi));
      if (stale === false) continue;
      // Spans already covered by a fresh ancestor summary (e.g. [0..7] covering [0..1]) are done.
      if (freshNodes.some((node) => node.lo <= lo && node.hi >= hi)) continue;
      pending.push({ lo, hi });
    }
  }
  return pending;
}

const MAX_SUMMARY_LENGTH = 280;

const buildExtractiveSummary = (
  parts: ReadonlyArray<string>,
  maxLength = MAX_SUMMARY_LENGTH,
): string => {
  const cleaned = parts
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter((part) => part.length > 0);
  if (cleaned.length === 0) return "";
  const joined = cleaned.join(" | ");
  if (joined.length <= maxLength) return joined;
  if (maxLength <= 1) return joined.slice(0, maxLength);
  return `${joined.slice(0, maxLength - 1).trimEnd()}…`;
};

const buildLeafSummary = (
  entries: ReadonlyArray<J3OptMemEntry>,
  lo: number,
  hi: number,
): string => {
  const contents = entries
    .filter((entry) => entry.idx >= lo && entry.idx <= hi)
    .map((entry) => entry.content);
  if (contents.length === 0) return `(empty span ${lo}..${hi})`;
  return buildExtractiveSummary(contents);
};

const selectWakeSummaries = (
  nodes: ReadonlyArray<J3OptMemNode>,
  coverEnd: number,
): ReadonlyArray<J3OptMemNode> => {
  if (coverEnd < 0) return [];
  const candidates = nodes
    .filter((node) => {
      const size = node.hi - node.lo + 1;
      return (
        !node.stale &&
        node.lo >= 0 &&
        node.hi <= coverEnd &&
        isPowerOfTwo(size) &&
        node.lo % size === 0
      );
    })
    .sort((a, b) => b.hi - b.lo - (a.hi - a.lo) || a.lo - b.lo);

  const selected: J3OptMemNode[] = [];
  for (const node of candidates) {
    const overlaps = selected.some((other) => node.lo <= other.hi && node.hi >= other.lo);
    if (!overlaps) selected.push(node);
  }
  return selected.sort((a, b) => a.lo - b.lo);
};

const extractFtsTokens = (query: string): ReadonlyArray<string> =>
  query.match(/[\p{L}\p{N}_]+/gu) ?? [];

const escapeLikePattern = (value: string): string =>
  value.replace(/[!%_]/g, (character) => `!${character}`);

const compileRegex = (query: string): Effect.Effect<RegExp, J3OperationError> =>
  Effect.try({
    try: () => new RegExp(query, "i"),
    catch: (cause) =>
      new J3OperationError({
        message: `Invalid OptMem regex query: ${cause instanceof Error ? cause.message : String(cause)}`,
      }),
  });

const formatWakeContext = (input: {
  readonly treeId: string;
  readonly totalEntries: number;
  readonly summaries: ReadonlyArray<J3OptMemNode>;
  readonly uncoveredEntries: ReadonlyArray<J3OptMemEntry>;
  readonly recentEntries: ReadonlyArray<J3OptMemEntry>;
  readonly pendingNapSpans: ReadonlyArray<OptMemSpan>;
}): string => {
  const lines: string[] = [`# OptMem context for ${input.treeId} (${input.totalEntries} entries)`];

  if (input.summaries.length > 0) {
    lines.push("", "## Summaries");
    for (const node of input.summaries) {
      lines.push(`- [${node.lo}..${node.hi}] ${node.summary}`);
    }
  }

  if (input.uncoveredEntries.length > 0) {
    lines.push("", "## Earlier entries");
    for (const entry of input.uncoveredEntries) {
      lines.push(`- [${entry.idx}] ${entry.author}: ${entry.content}`);
    }
  }

  if (input.recentEntries.length > 0) {
    lines.push("", "## Recent entries");
    for (const entry of input.recentEntries) {
      lines.push(`- [${entry.idx}] (${entry.createdAt}) ${entry.author}: ${entry.content}`);
    }
  }

  if (
    input.summaries.length === 0 &&
    input.uncoveredEntries.length === 0 &&
    input.recentEntries.length === 0
  ) {
    lines.push("", "(no entries)");
  }

  if (input.pendingNapSpans.length > 0) {
    lines.push(
      "",
      "## Pending nap spans",
      input.pendingNapSpans.map((span) => `[${span.lo}..${span.hi}]`).join(", "),
    );
  }

  return lines.join("\n");
};

export const layer = Layer.effect(
  OptMemService,
  Effect.gen(function* () {
    const { sql } = yield* J3Database;

    const loadEntries = (
      treeId: string,
    ): Effect.Effect<ReadonlyArray<J3OptMemEntry>, J3OperationError> =>
      sql<EntryRow>`
        SELECT * FROM j3_optmem_entries
        WHERE tree_id = ${treeId}
        ORDER BY idx ASC
      `.pipe(
        Effect.map((rows) => rows.map(mapEntryRow)),
        Effect.mapError(toOpError("Failed to load OptMem entries")),
      );

    const listNodes: OptMemServiceShape["listNodes"] = (treeId) =>
      sql<NodeRow>`
        SELECT * FROM j3_optmem_nodes
        WHERE tree_id = ${treeId}
        ORDER BY (hi - lo) DESC, lo ASC
      `.pipe(
        Effect.map((rows) => rows.map(mapNodeRow)),
        Effect.mapError(toOpError("Failed to list OptMem nodes")),
      );

    const upsertNode = (
      treeId: string,
      lo: number,
      hi: number,
      summary: string,
      now: string,
    ): Effect.Effect<void, J3OperationError> =>
      sql`
        INSERT INTO j3_optmem_nodes (tree_id, lo, hi, summary, stale, updated_at)
        VALUES (${treeId}, ${lo}, ${hi}, ${summary}, 0, ${now})
        ON CONFLICT(tree_id, lo, hi) DO UPDATE SET
          summary = excluded.summary,
          stale = 0,
          updated_at = excluded.updated_at
      `.pipe(Effect.mapError(toOpError("Failed to store OptMem summary node")));

    const memoNote: OptMemServiceShape["memoNote"] = Effect.fn("OptMemService.memoNote")(
      function* (input) {
        const content = input.content.trim();
        if (content.length > MAX_SUMMARY_LENGTH) {
          return yield* new J3OperationError({
            message: `OptMem note content exceeds ${MAX_SUMMARY_LENGTH} characters`,
          });
        }

        const now = DateTime.formatIso(yield* DateTime.now);

        const note = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const insertedRows = yield* sql<{ readonly id: number; readonly idx: number }>`
                INSERT INTO j3_optmem_entries (tree_id, idx, author, content, created_at)
                SELECT ${input.treeId}, COALESCE(MAX(idx), -1) + 1, ${input.author}, ${content}, ${now}
                FROM j3_optmem_entries
                WHERE tree_id = ${input.treeId}
                RETURNING id, idx
              `.pipe(Effect.mapError(toOpError("Failed to create OptMem entry")));
              const inserted = insertedRows[0];
              if (inserted === undefined) {
                return yield* new J3OperationError({ message: "Failed to create OptMem entry" });
              }

              yield* sql`
                INSERT INTO j3_optmem_fts (tree_id, idx, content)
                VALUES (${input.treeId}, ${inserted.idx}, ${content})
              `.pipe(Effect.mapError(toOpError("Failed to index OptMem entry")));

              return inserted;
            }),
          )
          .pipe(
            Effect.catchTags({
              SqlError: (cause) => toOpError("Failed to create OptMem entry")(cause),
            }),
          );

        return {
          id: note.id,
          treeId: input.treeId,
          idx: note.idx,
          author: input.author,
          content,
          createdAt: now,
        };
      },
    );

    const memoNap: OptMemServiceShape["memoNap"] = Effect.fn("OptMemService.memoNap")(
      function* (input) {
        const { treeId } = input;
        const { lo, hi, summary } = input;

        if (lo !== undefined || hi !== undefined || summary !== undefined) {
          if (lo === undefined || hi === undefined || summary === undefined) {
            return yield* new J3OperationError({
              message: "OptMem nap requires lo, hi, and summary together",
            });
          }
          if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < 0 || hi < lo) {
            return yield* new J3OperationError({
              message: `Invalid OptMem nap span: [${lo}, ${hi}]`,
            });
          }
          const trimmedSummary = summary.trim();
          if (trimmedSummary.length === 0) {
            return yield* new J3OperationError({
              message: "OptMem nap summary must not be empty",
            });
          }
          yield* upsertNode(
            treeId,
            lo,
            hi,
            trimmedSummary,
            DateTime.formatIso(yield* DateTime.now),
          );
          return yield* listNodes(treeId);
        }

        const entries = yield* loadEntries(treeId);
        const existingNodes = yield* listNodes(treeId);
        const pendingSpans = computePendingNapSpans(entries.length, existingNodes);
        const nodeMap = new Map(
          existingNodes.map((node) => [spanKey(node.lo, node.hi), node] as const),
        );
        const now = DateTime.formatIso(yield* DateTime.now);

        for (const span of pendingSpans) {
          const size = span.hi - span.lo + 1;
          let nodeSummary: string;
          if (size >= 4) {
            const half = size / 2;
            const left = nodeMap.get(spanKey(span.lo, span.lo + half - 1));
            const right = nodeMap.get(spanKey(span.lo + half, span.hi));
            if (left && right && !left.stale && !right.stale) {
              nodeSummary = buildExtractiveSummary([left.summary, right.summary]);
            } else {
              nodeSummary = buildLeafSummary(entries, span.lo, span.hi);
            }
          } else {
            nodeSummary = buildLeafSummary(entries, span.lo, span.hi);
          }

          yield* upsertNode(treeId, span.lo, span.hi, nodeSummary, now);
          nodeMap.set(spanKey(span.lo, span.hi), {
            treeId,
            lo: span.lo,
            hi: span.hi,
            summary: nodeSummary,
            stale: false,
            updatedAt: now,
          });
        }

        return yield* listNodes(treeId);
      },
    );

    const memoWake: OptMemServiceShape["memoWake"] = Effect.fn("OptMemService.memoWake")(
      function* (treeId, recentCount) {
        const entries = yield* loadEntries(treeId);
        const allNodes = yield* listNodes(treeId);
        const totalEntries = entries.length;
        const requestedRecent =
          recentCount === undefined || !Number.isFinite(recentCount)
            ? 4
            : Math.max(0, Math.floor(recentCount));
        const coverEnd = Math.max(-1, totalEntries - requestedRecent - 1);
        const summaries = selectWakeSummaries(
          allNodes.filter((node) => !node.stale),
          coverEnd,
        );
        const recentStart = coverEnd + 1;
        const recentEntries = entries.filter((entry) => entry.idx >= recentStart);
        const uncoveredEntries =
          coverEnd < 0
            ? []
            : entries.filter(
                (entry) =>
                  entry.idx >= 0 &&
                  entry.idx <= coverEnd &&
                  !summaries.some((node) => entry.idx >= node.lo && entry.idx <= node.hi),
              );
        const pendingNapSpans = computePendingNapSpans(totalEntries, allNodes);
        const formattedContext = formatWakeContext({
          treeId,
          totalEntries,
          summaries,
          uncoveredEntries,
          recentEntries,
          pendingNapSpans,
        });

        return {
          treeId,
          totalEntries,
          summaries,
          recentEntries,
          pendingNapSpans,
          formattedContext,
        };
      },
    );

    const memoRecall: OptMemServiceShape["memoRecall"] = Effect.fn("OptMemService.memoRecall")(
      function* (input) {
        const requestedLimit = input.limit ?? 20;
        const limit = Math.max(
          1,
          Math.min(100, Number.isFinite(requestedLimit) ? Math.floor(requestedLimit) : 20),
        );
        const query = input.query.trim();
        const mode = input.mode ?? "fts";

        if (mode === "regex") {
          const regex = yield* compileRegex(query);
          const entries = yield* loadEntries(input.treeId);
          return entries.filter((entry) => regex.test(entry.content)).slice(0, limit);
        }

        const runLike = (): Effect.Effect<ReadonlyArray<J3OptMemEntry>, J3OperationError> => {
          const pattern = `%${escapeLikePattern(query)}%`;
          return sql<EntryRow>`
            SELECT * FROM j3_optmem_entries
            WHERE tree_id = ${input.treeId}
              AND content LIKE ${pattern} ESCAPE '!'
            ORDER BY idx ASC
            LIMIT ${limit}
          `.pipe(
            Effect.map((rows) => rows.map(mapEntryRow)),
            Effect.mapError(toOpError("Failed to recall OptMem entries")),
          );
        };

        const tokens = extractFtsTokens(query);
        if (tokens.length === 0) return yield* runLike();

        const matchQuery = tokens.map((token) => `"${token.replaceAll('"', '""')}"`).join(" ");
        const ftsRows = yield* sql<EntryRow>`
          SELECT e.* FROM j3_optmem_fts
          JOIN j3_optmem_entries e
            ON e.tree_id = j3_optmem_fts.tree_id AND e.idx = j3_optmem_fts.idx
          WHERE j3_optmem_fts.tree_id = ${input.treeId}
            AND j3_optmem_fts MATCH ${matchQuery}
          ORDER BY e.idx ASC
          LIMIT ${limit}
        `.pipe(
          Effect.map((rows): ReadonlyArray<EntryRow> | null => (rows.length > 0 ? rows : null)),
          Effect.orElseSucceed(() => null),
        );

        if (ftsRows !== null) return ftsRows.map(mapEntryRow);
        return yield* runLike();
      },
    );

    const memoZoom: OptMemServiceShape["memoZoom"] = Effect.fn("OptMemService.memoZoom")(
      function* (input) {
        if (!Number.isInteger(input.lo) || !Number.isInteger(input.hi) || input.lo > input.hi) {
          return yield* new J3OperationError({
            message: `Invalid OptMem zoom range: [${input.lo}, ${input.hi}]`,
          });
        }

        const entryRows = yield* sql<EntryRow>`
          SELECT * FROM j3_optmem_entries
          WHERE tree_id = ${input.treeId}
            AND idx >= ${input.lo}
            AND idx <= ${input.hi}
          ORDER BY idx ASC
        `.pipe(Effect.mapError(toOpError("Failed to zoom OptMem entries")));
        const nodeRows = yield* sql<NodeRow>`
          SELECT * FROM j3_optmem_nodes
          WHERE tree_id = ${input.treeId}
            AND lo <= ${input.hi}
            AND hi >= ${input.lo}
          ORDER BY (hi - lo) DESC, lo ASC
        `.pipe(Effect.mapError(toOpError("Failed to zoom OptMem nodes")));

        return {
          entries: entryRows.map(mapEntryRow),
          nodes: nodeRows.map(mapNodeRow),
        };
      },
    );

    const memoForget: OptMemServiceShape["memoForget"] = Effect.fn("OptMemService.memoForget")(
      function* (input) {
        if (!Number.isInteger(input.lo) || !Number.isInteger(input.hi) || input.lo > input.hi) {
          return yield* new J3OperationError({
            message: `Invalid OptMem forget range: [${input.lo}, ${input.hi}]`,
          });
        }

        const deletedRows = yield* sql<{ readonly id: number }>`
          DELETE FROM j3_optmem_entries
          WHERE tree_id = ${input.treeId}
            AND idx >= ${input.lo}
            AND idx <= ${input.hi}
          RETURNING id
        `.pipe(Effect.mapError(toOpError("Failed to forget OptMem entries")));

        yield* sql`
          DELETE FROM j3_optmem_fts
          WHERE tree_id = ${input.treeId}
            AND idx >= ${input.lo}
            AND idx <= ${input.hi}
        `.pipe(Effect.mapError(toOpError("Failed to forget OptMem search index")));

        yield* sql`
          DELETE FROM j3_optmem_nodes
          WHERE tree_id = ${input.treeId}
            AND lo <= ${input.hi}
            AND hi >= ${input.lo}
        `.pipe(Effect.mapError(toOpError("Failed to forget OptMem summaries")));

        return deletedRows.length;
      },
    );

    const exportLog: OptMemServiceShape["exportLog"] = Effect.fn("OptMemService.exportLog")(
      function* (treeId) {
        const entries = yield* loadEntries(treeId);
        return entries
          .map((entry) => `[${entry.idx}] (${entry.createdAt}) ${entry.author}: ${entry.content}`)
          .join("\n");
      },
    );

    return {
      memoNote,
      memoNap,
      memoWake,
      memoRecall,
      memoZoom,
      memoForget,
      listNodes,
      exportLog,
    };
  }),
);
