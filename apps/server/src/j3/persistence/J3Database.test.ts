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
