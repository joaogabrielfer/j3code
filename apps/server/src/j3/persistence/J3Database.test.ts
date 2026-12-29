import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { J3Database, layerMemory } from "./J3Database.ts";
import {
  type J3Migration,
  J3_MIGRATION_HEAD,
  runJ3MigrationList,
  runJ3Migrations,
} from "./J3Migrations.ts";

describe("J3Database", () => {
  it.effect("runs foundation migrations and creates all j3_* tables idempotently", () =>
    Effect.gen(function* () {
      const { sql } = yield* J3Database;

      const tables = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'j3_%'
      `;
      const names = new Set(tables.map((t) => t.name));

      for (const expected of [
        "j3_schema_migrations",
        "j3_agents",
        "j3_channels",
        "j3_channel_members",
        "j3_messages",
        "j3_inbox_items",
        "j3_activity_events",
        "j3_queued_messages",
        "j3_optmem_entries",
        "j3_optmem_nodes",
        "j3_optmem_fts",
        "j3_artifacts",
        "j3_artifact_revisions",
        "j3_board_nodes",
        "j3_board_edges",
        "j3_queue_tasks",
        "j3_channel_working_set",
        "j3_entity_links",
      ]) {
        expect(names.has(expected)).toBe(true);
      }

      // Re-running migrations should be a no-op
      yield* runJ3Migrations(sql);
      const migrations = yield* sql<{ readonly id: number }>`
        SELECT id FROM j3_schema_migrations
      `;
      expect(migrations).toHaveLength(J3_MIGRATION_HEAD);
    }).pipe(Effect.provide(layerMemory)),
  );

  it.effect("migrates legacy channel memory tree ids and their OptMem rows", () =>
    Effect.gen(function* () {
      const { sql } = yield* J3Database;

      yield* sql`
        INSERT INTO j3_channels (id, kind, title, memory_tree_id, created_at, updated_at)
        VALUES ('chan_abc', 'group', 'Legacy Room', 'mem_chan_chan_abc', '2026-01-01', '2026-01-01')
      `;
      yield* sql`
        INSERT INTO j3_optmem_entries (tree_id, idx, author, content, created_at)
        VALUES ('mem_chan_chan_abc', 0, 'user', 'Legacy fact', '2026-01-01')
      `;
      yield* sql`
        INSERT INTO j3_optmem_nodes (tree_id, lo, hi, summary, stale, updated_at)
        VALUES ('mem_chan_chan_abc', 0, 0, 'Legacy summary', 0, '2026-01-01')
      `;
      yield* sql`
        INSERT INTO j3_optmem_fts (tree_id, idx, content)
        VALUES ('mem_chan_chan_abc', 0, 'Legacy fact')
      `;

      yield* sql`DELETE FROM j3_schema_migrations WHERE id = 5`;
      yield* runJ3Migrations(sql);

      const channels = yield* sql<{ readonly memory_tree_id: string }>`
        SELECT memory_tree_id FROM j3_channels WHERE id = 'chan_abc'
      `;
      expect(channels[0]?.memory_tree_id).toBe("mem_chan_abc");

      const entries = yield* sql<{ readonly tree_id: string }>`
        SELECT tree_id FROM j3_optmem_entries WHERE content = 'Legacy fact'
      `;
      expect(entries.map((row) => row.tree_id)).toEqual(["mem_chan_abc"]);

      const nodes = yield* sql<{ readonly tree_id: string }>`
        SELECT tree_id FROM j3_optmem_nodes WHERE summary = 'Legacy summary'
      `;
      expect(nodes.map((row) => row.tree_id)).toEqual(["mem_chan_abc"]);

      const ftsRows = yield* sql<{ readonly tree_id: string }>`
        SELECT tree_id FROM j3_optmem_fts WHERE content = 'Legacy fact'
      `;
      expect(ftsRows.map((row) => row.tree_id)).toEqual(["mem_chan_abc"]);
    }).pipe(Effect.provide(layerMemory)),
  );

  it.effect(
    "rolls back a failing migration without persisting partial schema or migration row",
    () =>
      Effect.gen(function* () {
        const { sql } = yield* J3Database;

        const failingMigration: J3Migration = {
          id: 999,
          name: "999_partial_rollback",
          run: (migrationSql) =>
            Effect.gen(function* () {
              yield* migrationSql`ALTER TABLE j3_channels ADD COLUMN migration_probe TEXT`;
              yield* migrationSql`CREATE TABLE j3_should_rollback (id INTEGER PRIMARY KEY)`;
              yield* migrationSql`INSERT INTO j3_missing_table (id) VALUES (1)`;
            }),
        };

        const failure = yield* Effect.flip(runJ3MigrationList(sql, [failingMigration]));
        expect(failure).toBeDefined();

        const columns = yield* sql<{ readonly name: string }>`
        SELECT name FROM pragma_table_info('j3_channels')
      `;
        expect(columns.some((column) => column.name === "migration_probe")).toBe(false);

        const rollbackTables = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_schema
        WHERE type = 'table' AND name = 'j3_should_rollback'
      `;
        expect(rollbackTables).toHaveLength(0);

        const failedRows = yield* sql<{ readonly id: number }>`
        SELECT id FROM j3_schema_migrations WHERE id = 999
      `;
        expect(failedRows).toHaveLength(0);

        const repairedMigration: J3Migration = {
          id: 999,
          name: "999_partial_rollback",
          run: (migrationSql) =>
            migrationSql`ALTER TABLE j3_channels ADD COLUMN migration_probe TEXT`,
        };
        yield* runJ3MigrationList(sql, [repairedMigration]);

        const repairedColumns = yield* sql<{ readonly name: string }>`
        SELECT name FROM pragma_table_info('j3_channels')
      `;
        expect(repairedColumns.some((column) => column.name === "migration_probe")).toBe(true);
        const repairedRows = yield* sql<{ readonly id: number }>`
        SELECT id FROM j3_schema_migrations WHERE id = 999
      `;
        expect(repairedRows).toHaveLength(1);
      }).pipe(Effect.provide(layerMemory)),
  );
});
