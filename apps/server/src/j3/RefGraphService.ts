// oxlint-disable effecttsgo/deterministic-keys -- J3 services use the j3/ tag namespace required by this module.
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  J3OperationError,
  type J3EntityLink,
  type J3EntityLinkInput,
  type J3WorkingSetItem,
  type J3WorkingSetPinInput,
} from "@t3tools/contracts";

import { J3Database } from "./persistence/J3Database.ts";
import { setJ3ThreadContextPart } from "./threadContext.ts";

const THREAD_CHANNEL_PREFIX = "thread_";

export interface RefGraphServiceShape {
  readonly pinToWorkingSet: (
    input: J3WorkingSetPinInput,
  ) => Effect.Effect<J3WorkingSetItem, J3OperationError>;
  readonly unpinFromWorkingSet: (
    channelId: string,
    refUri: string,
  ) => Effect.Effect<void, J3OperationError>;
  readonly listWorkingSet: (
    channelId: string,
  ) => Effect.Effect<ReadonlyArray<J3WorkingSetItem>, J3OperationError>;
  readonly compileWorkingSetToc: (channelId: string) => Effect.Effect<string, J3OperationError>;
  readonly buildWorkingSetToc: (channelId: string) => Effect.Effect<string, J3OperationError>;
  readonly addLink: (input: J3EntityLinkInput) => Effect.Effect<J3EntityLink, J3OperationError>;
  readonly removeLink: (
    fromUri: string,
    toUri: string,
    relation?: string,
  ) => Effect.Effect<void, J3OperationError>;
  readonly getBacklinks: (
    refUri: string,
  ) => Effect.Effect<ReadonlyArray<J3EntityLink>, J3OperationError>;
  readonly getOutgoingLinks: (
    refUri: string,
  ) => Effect.Effect<ReadonlyArray<J3EntityLink>, J3OperationError>;
}

export class RefGraphService extends Context.Service<RefGraphService, RefGraphServiceShape>()(
  "j3/RefGraphService",
) {}

interface WorkingSetRow {
  readonly channel_id: string;
  readonly ref_uri: string;
  readonly pinned_at: string;
  readonly folder: string | null;
}

interface ArtifactLookupRow {
  readonly title: string;
  readonly kind: string;
  readonly version: number;
}

interface TaskLookupRow {
  readonly title: string;
}

interface BoardNodeCountRow {
  readonly node_count: number;
}

interface EntityLinkRow {
  readonly from_uri: string;
  readonly to_uri: string;
  readonly relation: string;
}

interface RefMetadata {
  readonly title: string | null;
  readonly kind: string | null;
  readonly version: number | null;
}

const mapLinkRow = (row: EntityLinkRow): J3EntityLink => ({
  fromUri: row.from_uri,
  toUri: row.to_uri,
  relation: row.relation,
});

const toOpError = (prefix: string) => (cause: unknown) =>
  new J3OperationError({
    message: `${prefix}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

export const layer = Layer.effect(
  RefGraphService,
  Effect.gen(function* () {
    const { sql } = yield* J3Database;

    const resolveRefMetadata: (refUri: string) => Effect.Effect<RefMetadata, J3OperationError> =
      Effect.fn("RefGraphService.resolveRefMetadata")(function* (refUri: string) {
        const colonIndex = refUri.indexOf(":");
        const prefix = colonIndex >= 0 ? refUri.slice(0, colonIndex) : "";
        const identifier = colonIndex >= 0 ? refUri.slice(colonIndex + 1) : refUri;

        if (prefix === "art" || prefix === "adr") {
          const rows = yield* sql<ArtifactLookupRow>`
          SELECT title, kind, version FROM j3_artifacts
          WHERE slug = ${identifier}
          LIMIT 1
        `.pipe(Effect.mapError(toOpError("Failed to resolve artifact ref")));
          const row = rows[0];
          if (!row) {
            return { title: null, kind: prefix, version: null };
          }
          return { title: row.title, kind: row.kind, version: row.version };
        }

        if (prefix === "task") {
          const taskId = Number(identifier);
          if (!Number.isFinite(taskId)) {
            return { title: null, kind: "task", version: null };
          }
          const rows = yield* sql<TaskLookupRow>`
          SELECT title FROM j3_queue_tasks
          WHERE id = ${taskId}
          LIMIT 1
        `.pipe(Effect.mapError(toOpError("Failed to resolve task ref")));
          return { title: rows[0]?.title ?? null, kind: "task", version: null };
        }

        if (prefix === "board") {
          const rows = yield* sql<BoardNodeCountRow>`
          SELECT COUNT(*) AS node_count FROM j3_board_nodes
          WHERE board_id = ${identifier}
        `.pipe(Effect.mapError(toOpError("Failed to resolve board ref")));
          const count = rows[0]?.node_count ?? 0;
          return { title: `${count} nodes`, kind: "board", version: null };
        }

        return { title: null, kind: prefix || null, version: null };
      });

    const buildWorkingSetItem = (
      channelId: string,
      refUri: string,
      pinnedAt: string,
      folder: string | null = null,
    ): Effect.Effect<J3WorkingSetItem, J3OperationError> =>
      resolveRefMetadata(refUri).pipe(
        Effect.map((metadata) => ({
          channelId,
          refUri,
          pinnedAt,
          folder,
          title: metadata.title,
          kind: metadata.kind,
          version: metadata.version,
        })),
      );

    const pinToWorkingSet: RefGraphServiceShape["pinToWorkingSet"] = Effect.fn(
      "RefGraphService.pinToWorkingSet",
    )(function* (input) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const folder = input.folder?.trim() || null;
      yield* sql`
        INSERT INTO j3_channel_working_set (channel_id, ref_uri, pinned_at, folder)
        VALUES (${input.channelId}, ${input.refUri}, ${now}, ${folder})
        ON CONFLICT(channel_id, ref_uri) DO UPDATE SET
          pinned_at = excluded.pinned_at,
          folder = COALESCE(excluded.folder, j3_channel_working_set.folder)
      `.pipe(Effect.mapError(toOpError("Failed to pin working set item")));

      const item = yield* buildWorkingSetItem(input.channelId, input.refUri, now, folder);
      yield* syncThreadWorkingSet(input.channelId);
      return item;
    });

    const unpinFromWorkingSet: RefGraphServiceShape["unpinFromWorkingSet"] = Effect.fn(
      "RefGraphService.unpinFromWorkingSet",
    )(function* (channelId, refUri) {
      yield* sql`
        DELETE FROM j3_channel_working_set
        WHERE channel_id = ${channelId} AND ref_uri = ${refUri}
      `.pipe(Effect.asVoid, Effect.mapError(toOpError("Failed to unpin working set item")));
      yield* syncThreadWorkingSet(channelId);
    });

    const listWorkingSet: RefGraphServiceShape["listWorkingSet"] = Effect.fn(
      "RefGraphService.listWorkingSet",
    )(function* (channelId) {
      const rows = yield* sql<WorkingSetRow>`
        SELECT channel_id, ref_uri, pinned_at, folder
        FROM j3_channel_working_set
        WHERE channel_id = ${channelId}
        ORDER BY pinned_at ASC
      `.pipe(Effect.mapError(toOpError("Failed to list working set")));

      return yield* Effect.forEach(rows, (row) =>
        buildWorkingSetItem(row.channel_id, row.ref_uri, row.pinned_at, row.folder ?? null),
      );
    });

    const compileWorkingSetToc: RefGraphServiceShape["compileWorkingSetToc"] = Effect.fn(
      "RefGraphService.compileWorkingSetToc",
    )(function* (channelId) {
      const items = yield* listWorkingSet(channelId);
      const lines = [
        "## Working Set",
        "",
        "| Ref | Title | Kind | Version |",
        "| --- | --- | --- | --- |",
      ];
      if (items.length === 0) {
        lines.push("| _none_ | - | - | - |");
      } else {
        for (const item of items) {
          const title = (item.title ?? "-").replace(/\|/g, "\\|");
          const kind = item.kind ?? "-";
          const version = item.version !== null ? `v${item.version}` : "-";
          lines.push(`| ${item.refUri} | ${title} | ${kind} | ${version} |`);
        }
      }
      return lines.join("\n");
    });

    const buildWorkingSetToc: RefGraphServiceShape["buildWorkingSetToc"] = Effect.fn(
      "RefGraphService.buildWorkingSetToc",
    )(function* (channelId) {
      const items = yield* listWorkingSet(channelId);
      if (items.length === 0) return "";
      const toc = yield* compileWorkingSetToc(channelId);
      return `<working_set>\n${toc}\n</working_set>`;
    });

    const syncThreadWorkingSet = Effect.fn("RefGraphService.syncThreadWorkingSet")(function* (
      channelId: string,
    ) {
      if (!channelId.startsWith(THREAD_CHANNEL_PREFIX)) return;
      const threadId = channelId.slice(THREAD_CHANNEL_PREFIX.length);
      if (threadId === "") return;
      const toc = yield* buildWorkingSetToc(channelId);
      setJ3ThreadContextPart(threadId, "working_set", toc);
    });

    const addLink: RefGraphServiceShape["addLink"] = Effect.fn("RefGraphService.addLink")(
      function* (input) {
        const relation = input.relation ?? "references";
        yield* sql`
          INSERT OR IGNORE INTO j3_entity_links (from_uri, to_uri, relation)
          VALUES (${input.fromUri}, ${input.toUri}, ${relation})
        `.pipe(Effect.mapError(toOpError("Failed to add entity link")));
        return {
          fromUri: input.fromUri,
          toUri: input.toUri,
          relation,
        };
      },
    );

    const removeLink: RefGraphServiceShape["removeLink"] = (fromUri, toUri, relation) => {
      if (relation !== undefined) {
        return sql`
          DELETE FROM j3_entity_links
          WHERE from_uri = ${fromUri} AND to_uri = ${toUri} AND relation = ${relation}
        `.pipe(Effect.asVoid, Effect.mapError(toOpError("Failed to remove entity link")));
      }
      return sql`
        DELETE FROM j3_entity_links
        WHERE from_uri = ${fromUri} AND to_uri = ${toUri}
      `.pipe(Effect.asVoid, Effect.mapError(toOpError("Failed to remove entity link")));
    };

    const getBacklinks: RefGraphServiceShape["getBacklinks"] = (refUri) =>
      sql<EntityLinkRow>`
        SELECT from_uri, to_uri, relation FROM j3_entity_links
        WHERE to_uri = ${refUri}
        ORDER BY from_uri ASC, relation ASC
      `.pipe(
        Effect.map((rows) => rows.map(mapLinkRow)),
        Effect.mapError(toOpError("Failed to get entity backlinks")),
      );

    const getOutgoingLinks: RefGraphServiceShape["getOutgoingLinks"] = (refUri) =>
      sql<EntityLinkRow>`
        SELECT from_uri, to_uri, relation FROM j3_entity_links
        WHERE from_uri = ${refUri}
        ORDER BY to_uri ASC, relation ASC
      `.pipe(
        Effect.map((rows) => rows.map(mapLinkRow)),
        Effect.mapError(toOpError("Failed to get outgoing entity links")),
      );

    const pinnedThreadChannels = yield* sql<{ readonly channel_id: string }>`
      SELECT DISTINCT channel_id FROM j3_channel_working_set
      WHERE channel_id LIKE 'thread_%'
    `.pipe(Effect.orElseSucceed(() => []));
    yield* Effect.forEach(
      pinnedThreadChannels,
      ({ channel_id }) => syncThreadWorkingSet(channel_id),
      { discard: true },
    ).pipe(Effect.ignore({ log: true }));

    return {
      pinToWorkingSet,
      unpinFromWorkingSet,
      listWorkingSet,
      compileWorkingSetToc,
      buildWorkingSetToc,
      addLink,
      removeLink,
      getBacklinks,
      getOutgoingLinks,
    };
  }),
);
