// oxlint-disable effecttsgo/node-builtin-import -- Artifact export writes files with node:fs/promises.
// oxlint-disable effecttsgo/deterministic-keys -- J3 services use the j3/ tag namespace required by this module.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import {
  J3OperationError,
  type J3Artifact,
  type J3ArtifactKind,
  type J3ArtifactRevision,
  type J3CreateArtifactInput,
  type J3DistillChannelInput,
  type J3PatchArtifactInput,
} from "@t3tools/contracts";

import { InboxActivityService } from "./InboxActivityService.ts";
import { RefGraphService } from "./RefGraphService.ts";
import { J3Database } from "./persistence/J3Database.ts";
import { setJ3ThreadContextPart } from "./threadContext.ts";

export interface ArtifactStateRecord {
  readonly artifactId: string;
  readonly state: Record<string, unknown>;
  readonly stateVersion: number;
  readonly events: ReadonlyArray<unknown>;
  readonly updatedAt: string | null;
}

export interface ArtifactServiceShape {
  readonly listArtifacts: (
    channelId?: string,
    kind?: J3ArtifactKind,
  ) => Effect.Effect<ReadonlyArray<J3Artifact>, J3OperationError>;
  readonly getArtifact: (idOrSlug: string) => Effect.Effect<J3Artifact | null, J3OperationError>;
  readonly createArtifact: (
    input: J3CreateArtifactInput,
  ) => Effect.Effect<J3Artifact, J3OperationError>;
  readonly patchArtifact: (
    input: J3PatchArtifactInput,
  ) => Effect.Effect<J3Artifact, J3OperationError>;
  readonly listRevisions: (
    artifactId: string,
  ) => Effect.Effect<ReadonlyArray<J3ArtifactRevision>, J3OperationError>;
  readonly getArtifactState: (
    idOrSlug: string,
  ) => Effect.Effect<ArtifactStateRecord, J3OperationError>;
  readonly patchArtifactState: (
    idOrSlug: string,
    input: {
      readonly patch?: Record<string, unknown>;
      readonly event?: unknown;
    },
  ) => Effect.Effect<ArtifactStateRecord, J3OperationError>;
  readonly exportArtifactToFile: (
    idOrSlug: string,
    targetPath?: string,
  ) => Effect.Effect<
    { readonly artifact: J3Artifact; readonly writtenPath: string },
    J3OperationError
  >;
  readonly distillChannel: (
    input: J3DistillChannelInput,
  ) => Effect.Effect<
    { readonly artifact: J3Artifact; readonly collapsedCount: number; readonly refUri: string },
    J3OperationError
  >;
}

export class ArtifactService extends Context.Service<ArtifactService, ArtifactServiceShape>()(
  "j3/ArtifactService",
) {}

interface ArtifactRow {
  readonly id: string;
  readonly slug: string;
  readonly channel_id: string;
  readonly kind: J3ArtifactKind;
  readonly title: string;
  readonly content: string;
  readonly version: number;
  readonly sync_file_path: string | null;
  readonly updated_by: string;
  readonly updated_at: string;
}

interface RevisionRow {
  readonly artifact_id: string;
  readonly version: number;
  readonly content: string;
  readonly author: string;
  readonly created_at: string;
}

interface ArtifactStateRow {
  readonly artifact_id: string;
  readonly state_json: string;
  readonly state_version: number;
  readonly events_json: string;
  readonly updated_at: string;
}

interface MessageIdRow {
  readonly id: string;
}

const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const mergeState = (
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> => {
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const current = merged[key];
    merged[key] =
      isPlainRecord(current) && isPlainRecord(value) ? mergeState(current, value) : value;
  }
  return merged;
};

const parseStateJson = (raw: string): Record<string, unknown> => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlainRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const parseEventsJson = (raw: string): ReadonlyArray<unknown> => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const mapArtifactRow = (row: ArtifactRow): J3Artifact => ({
  id: row.id,
  slug: row.slug,
  channelId: row.channel_id,
  kind: row.kind,
  title: row.title,
  content: row.content,
  version: row.version,
  syncFilePath: row.sync_file_path,
  updatedBy: row.updated_by,
  updatedAt: row.updated_at,
});

const mapRevisionRow = (row: RevisionRow): J3ArtifactRevision => ({
  artifactId: row.artifact_id,
  version: row.version,
  content: row.content,
  author: row.author,
  createdAt: row.created_at,
});

const mapArtifactStateRow = (row: ArtifactStateRow): ArtifactStateRecord => ({
  artifactId: row.artifact_id,
  state: parseStateJson(row.state_json),
  stateVersion: row.state_version,
  events: parseEventsJson(row.events_json),
  updatedAt: row.updated_at,
});

export const artifactRefUri = (kind: J3ArtifactKind, slug: string): string =>
  kind === "adr" ? `adr:${slug}` : `art:${slug}`;

const slugifyTitle = (title: string): string => {
  const slug = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return slug || "artifact";
};

const toOpError = (prefix: string) => (cause: unknown) =>
  new J3OperationError({
    message: `${prefix}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

export const layer = Layer.effect(
  ArtifactService,
  Effect.gen(function* () {
    const { sql } = yield* J3Database;
    const inbox = yield* InboxActivityService;
    const refGraph = yield* RefGraphService;

    const listArtifacts: ArtifactServiceShape["listArtifacts"] = (channelId, kind) => {
      if (channelId !== undefined && kind !== undefined) {
        return sql<ArtifactRow>`
          SELECT * FROM j3_artifacts
          WHERE channel_id = ${channelId} AND kind = ${kind}
          ORDER BY updated_at DESC
        `.pipe(
          Effect.map((rows) => rows.map(mapArtifactRow)),
          Effect.mapError(toOpError("Failed to list artifacts")),
        );
      }
      if (channelId !== undefined) {
        return sql<ArtifactRow>`
          SELECT * FROM j3_artifacts
          WHERE channel_id = ${channelId}
          ORDER BY updated_at DESC
        `.pipe(
          Effect.map((rows) => rows.map(mapArtifactRow)),
          Effect.mapError(toOpError("Failed to list artifacts")),
        );
      }
      if (kind !== undefined) {
        return sql<ArtifactRow>`
          SELECT * FROM j3_artifacts
          WHERE kind = ${kind}
          ORDER BY updated_at DESC
        `.pipe(
          Effect.map((rows) => rows.map(mapArtifactRow)),
          Effect.mapError(toOpError("Failed to list artifacts")),
        );
      }
      return sql<ArtifactRow>`
        SELECT * FROM j3_artifacts
        ORDER BY updated_at DESC
      `.pipe(
        Effect.map((rows) => rows.map(mapArtifactRow)),
        Effect.mapError(toOpError("Failed to list artifacts")),
      );
    };

    const getArtifact: ArtifactServiceShape["getArtifact"] = (idOrSlug) =>
      sql<ArtifactRow>`
        SELECT * FROM j3_artifacts
        WHERE id = ${idOrSlug} OR slug = ${idOrSlug}
        ORDER BY CASE WHEN id = ${idOrSlug} THEN 0 ELSE 1 END
        LIMIT 1
      `.pipe(
        Effect.map((rows) => (rows[0] ? mapArtifactRow(rows[0]) : null)),
        Effect.mapError(toOpError("Failed to get artifact")),
      );

    const slugExists = (slug: string): Effect.Effect<boolean, J3OperationError> =>
      sql<{ readonly id: string }>`
        SELECT id FROM j3_artifacts WHERE slug = ${slug} LIMIT 1
      `.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError(toOpError("Failed to check artifact slug")),
      );

    const resolveUniqueSlug: (
      title: string,
      explicitSlug: string | undefined,
    ) => Effect.Effect<string, J3OperationError> = Effect.fn("ArtifactService.resolveUniqueSlug")(
      function* (title: string, explicitSlug: string | undefined) {
        if (explicitSlug !== undefined && explicitSlug.trim().length > 0) {
          return explicitSlug.trim();
        }
        const base = slugifyTitle(title);
        let slug = base;
        let attempts = 0;
        let exists = yield* slugExists(slug);
        while (exists && attempts < 20) {
          attempts += 1;
          slug = `${base}-${NodeCrypto.randomUUID().slice(0, 4)}`;
          exists = yield* slugExists(slug);
        }
        return slug;
      },
    );

    const refreshWorkingSetContext = Effect.fn("ArtifactService.refreshWorkingSetContext")(
      function* (channelId: string) {
        if (!channelId.startsWith("thread_")) return;
        const threadId = channelId.slice("thread_".length);
        if (threadId === "") return;
        const toc = yield* refGraph.buildWorkingSetToc(channelId);
        setJ3ThreadContextPart(threadId, "working_set", toc);
      },
      Effect.ignore({ log: true }),
    );

    const refreshArtifactWorkingSetContexts = Effect.fn(
      "ArtifactService.refreshArtifactWorkingSetContexts",
    )(function* (slug: string, id: string) {
      const rows = yield* sql<{ readonly channel_id: string }>`
        SELECT DISTINCT channel_id FROM j3_channel_working_set
        WHERE ref_uri = ${`art:${slug}`}
           OR ref_uri = ${`adr:${slug}`}
           OR ref_uri = ${`art:${id}`}
           OR ref_uri = ${`adr:${id}`}
      `.pipe(Effect.orElseSucceed(() => []));
      yield* Effect.forEach(rows, ({ channel_id }) => refreshWorkingSetContext(channel_id), {
        discard: true,
      });
    });

    const createArtifact: ArtifactServiceShape["createArtifact"] = Effect.fn(
      "ArtifactService.createArtifact",
    )(function* (input) {
      const id = `art_${NodeCrypto.randomUUID().slice(0, 12)}`;
      const kind = input.kind ?? "markdown";
      const author = input.author ?? "system";
      const now = DateTime.formatIso(yield* DateTime.now);
      const slug = yield* resolveUniqueSlug(input.title, input.slug);
      const syncFilePath = input.syncFilePath ?? null;
      const refUri = artifactRefUri(kind, slug);

      yield* sql`
        INSERT INTO j3_artifacts (
          id, slug, channel_id, kind, title, content, version,
          sync_file_path, updated_by, updated_at
        ) VALUES (
          ${id}, ${slug}, ${input.channelId}, ${kind}, ${input.title}, ${input.content},
          1, ${syncFilePath}, ${author}, ${now}
        )
      `.pipe(Effect.mapError(toOpError("Failed to create artifact")));

      yield* sql`
        INSERT INTO j3_artifact_revisions (
          artifact_id, version, content, author, created_at
        ) VALUES (${id}, 1, ${input.content}, ${author}, ${now})
      `.pipe(Effect.mapError(toOpError("Failed to insert artifact revision")));

      yield* refGraph.pinToWorkingSet({ channelId: input.channelId, refUri });
      yield* refreshArtifactWorkingSetContexts(slug, id);

      yield* inbox.recordActivity({
        channelId: input.channelId,
        actor: author,
        eventType: "artifact_created",
        summary: `Created artifact "${input.title}" (${slug})`,
        refUri,
      });

      return {
        id,
        slug,
        channelId: input.channelId,
        kind,
        title: input.title,
        content: input.content,
        version: 1,
        syncFilePath,
        updatedBy: author,
        updatedAt: now,
      };
    });

    const patchArtifact: ArtifactServiceShape["patchArtifact"] = Effect.fn(
      "ArtifactService.patchArtifact",
    )(function* (input) {
      const existing = yield* getArtifact(input.idOrSlug);
      if (!existing) {
        return yield* new J3OperationError({
          message: `Artifact not found: ${input.idOrSlug}`,
        });
      }
      if (existing.version !== input.expectedVersion) {
        return yield* new J3OperationError({
          message: `Artifact version conflict for ${existing.slug}: expected v${input.expectedVersion}, current is v${existing.version}`,
        });
      }

      const nextVersion = existing.version + 1;
      const nextTitle = input.title ?? existing.title;
      const nextKind = input.kind ?? existing.kind;
      const author = input.author ?? "system";
      const nextSyncFilePath =
        input.syncFilePath !== undefined ? input.syncFilePath : existing.syncFilePath;
      const now = DateTime.formatIso(yield* DateTime.now);
      const refUri = artifactRefUri(nextKind, existing.slug);

      const updatedRows = yield* sql<{ readonly id: string }>`
        UPDATE j3_artifacts
        SET kind = ${nextKind},
            title = ${nextTitle},
            content = ${input.content},
            version = ${nextVersion},
            sync_file_path = ${nextSyncFilePath},
            updated_by = ${author},
            updated_at = ${now}
        WHERE id = ${existing.id} AND version = ${input.expectedVersion}
        RETURNING id
      `.pipe(Effect.mapError(toOpError("Failed to update artifact")));
      if (updatedRows.length === 0) {
        const current = yield* getArtifact(existing.id);
        return yield* new J3OperationError({
          message: `Artifact version conflict for ${existing.slug}: expected v${input.expectedVersion}, current is v${current?.version ?? existing.version}`,
        });
      }

      yield* sql`
        INSERT INTO j3_artifact_revisions (
          artifact_id, version, content, author, created_at
        ) VALUES (${existing.id}, ${nextVersion}, ${input.content}, ${author}, ${now})
      `.pipe(Effect.mapError(toOpError("Failed to insert artifact revision")));

      yield* refreshArtifactWorkingSetContexts(existing.slug, existing.id);

      yield* inbox.recordActivity({
        channelId: existing.channelId,
        actor: author,
        eventType: "artifact_updated",
        summary: `Updated artifact "${nextTitle}" to v${nextVersion}`,
        refUri,
      });

      return {
        ...existing,
        kind: nextKind,
        title: nextTitle,
        content: input.content,
        version: nextVersion,
        syncFilePath: nextSyncFilePath,
        updatedBy: author,
        updatedAt: now,
      };
    });

    const listRevisions: ArtifactServiceShape["listRevisions"] = Effect.fn(
      "ArtifactService.listRevisions",
    )(function* (artifactId) {
      const artifact = yield* getArtifact(artifactId);
      const resolvedId = artifact?.id ?? artifactId;
      const rows = yield* sql<RevisionRow>`
        SELECT artifact_id, version, content, author, created_at
        FROM j3_artifact_revisions
        WHERE artifact_id = ${resolvedId}
        ORDER BY version DESC
      `.pipe(Effect.mapError(toOpError("Failed to list artifact revisions")));
      return rows.map(mapRevisionRow);
    });

    const getArtifactState: ArtifactServiceShape["getArtifactState"] = Effect.fn(
      "ArtifactService.getArtifactState",
    )(function* (idOrSlug) {
      const artifact = yield* getArtifact(idOrSlug);
      if (!artifact) {
        return yield* new J3OperationError({
          message: `Artifact not found: ${idOrSlug}`,
        });
      }
      const rows = yield* sql<ArtifactStateRow>`
        SELECT * FROM j3_artifact_state
        WHERE artifact_id = ${artifact.id}
        LIMIT 1
      `.pipe(Effect.mapError(toOpError("Failed to get artifact state")));
      const row = rows[0];
      if (!row) {
        return {
          artifactId: artifact.id,
          state: {},
          stateVersion: 0,
          events: [],
          updatedAt: null,
        };
      }
      return mapArtifactStateRow(row);
    });

    const patchArtifactState: ArtifactServiceShape["patchArtifactState"] = Effect.fn(
      "ArtifactService.patchArtifactState",
    )(function* (idOrSlug, input) {
      const artifact = yield* getArtifact(idOrSlug);
      if (!artifact) {
        return yield* new J3OperationError({
          message: `Artifact not found: ${idOrSlug}`,
        });
      }
      const existing = yield* getArtifactState(artifact.id);
      const now = DateTime.formatIso(yield* DateTime.now);
      const nextState =
        input.patch !== undefined ? mergeState(existing.state, input.patch) : existing.state;
      const nextEvents =
        input.event !== undefined
          ? [...existing.events, { at: now, payload: input.event }].slice(-100)
          : existing.events;
      const nextVersion = existing.stateVersion + 1;

      yield* sql`
        INSERT INTO j3_artifact_state (
          artifact_id, state_json, state_version, events_json, updated_at
        ) VALUES (
          ${artifact.id}, ${encodeUnknownJson(nextState)}, ${nextVersion},
          ${encodeUnknownJson(nextEvents)}, ${now}
        )
        ON CONFLICT(artifact_id) DO UPDATE SET
          state_json = excluded.state_json,
          state_version = excluded.state_version,
          events_json = excluded.events_json,
          updated_at = excluded.updated_at
      `.pipe(Effect.mapError(toOpError("Failed to update artifact state")));

      return {
        artifactId: artifact.id,
        state: nextState,
        stateVersion: nextVersion,
        events: nextEvents,
        updatedAt: now,
      };
    });

    const exportArtifactToFile: ArtifactServiceShape["exportArtifactToFile"] = Effect.fn(
      "ArtifactService.exportArtifactToFile",
    )(function* (idOrSlug, targetPath) {
      const artifact = yield* getArtifact(idOrSlug);
      if (!artifact) {
        return yield* new J3OperationError({
          message: `Artifact not found: ${idOrSlug}`,
        });
      }
      const configuredPath = (targetPath ?? artifact.syncFilePath)?.trim() ?? "";
      const resolvedPath =
        configuredPath.length > 0
          ? configuredPath
          : NodePath.join(
              NodeOS.homedir(),
              ".j3",
              "exports",
              `${artifact.slug}.${artifact.kind === "html" ? "html" : "md"}`,
            );

      yield* Effect.tryPromise({
        try: async () => {
          await NodeFSP.mkdir(NodePath.dirname(resolvedPath), { recursive: true });
          await NodeFSP.writeFile(resolvedPath, artifact.content, "utf8");
        },
        catch: toOpError("Failed to export artifact to file"),
      });

      if (artifact.syncFilePath === resolvedPath) {
        return { artifact, writtenPath: resolvedPath };
      }

      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        UPDATE j3_artifacts
        SET sync_file_path = ${resolvedPath}, updated_at = ${now}
        WHERE id = ${artifact.id}
      `.pipe(Effect.mapError(toOpError("Failed to update artifact sync file path")));

      return {
        artifact: { ...artifact, syncFilePath: resolvedPath, updatedAt: now },
        writtenPath: resolvedPath,
      };
    });

    const distillChannel: ArtifactServiceShape["distillChannel"] = Effect.fn(
      "ArtifactService.distillChannel",
    )(function* (input) {
      const artifact = yield* createArtifact({
        channelId: input.channelId,
        kind: input.kind ?? "markdown",
        title: input.title,
        content: input.summary,
        author: input.author ?? "system",
      });
      const refUri = artifactRefUri(artifact.kind, artifact.slug);

      const pendingMessages =
        input.upToSeq !== undefined
          ? yield* sql<MessageIdRow>`
              SELECT id FROM j3_messages
              WHERE channel_id = ${input.channelId}
                AND collapsed_into_ref IS NULL
                AND seq <= ${input.upToSeq}
            `.pipe(Effect.mapError(toOpError("Failed to load channel messages for distillation")))
          : yield* sql<MessageIdRow>`
              SELECT id FROM j3_messages
              WHERE channel_id = ${input.channelId}
                AND collapsed_into_ref IS NULL
            `.pipe(Effect.mapError(toOpError("Failed to load channel messages for distillation")));

      if (input.upToSeq !== undefined) {
        yield* sql`
          UPDATE j3_messages
          SET collapsed_into_ref = ${refUri}
          WHERE channel_id = ${input.channelId}
            AND collapsed_into_ref IS NULL
            AND seq <= ${input.upToSeq}
        `.pipe(Effect.mapError(toOpError("Failed to collapse channel messages")));
      } else {
        yield* sql`
          UPDATE j3_messages
          SET collapsed_into_ref = ${refUri}
          WHERE channel_id = ${input.channelId}
            AND collapsed_into_ref IS NULL
        `.pipe(Effect.mapError(toOpError("Failed to collapse channel messages")));
      }

      yield* refGraph.addLink({
        fromUri: `chan:${input.channelId}`,
        toUri: refUri,
        relation: "distilled_into",
      });

      return {
        artifact,
        collapsedCount: pendingMessages.length,
        refUri,
      };
    });

    return {
      listArtifacts,
      getArtifact,
      createArtifact,
      patchArtifact,
      listRevisions,
      getArtifactState,
      patchArtifactState,
      exportArtifactToFile,
      distillChannel,
    };
  }),
);
