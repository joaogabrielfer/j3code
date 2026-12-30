// oxlint-disable t3code/prefer-effect-fn effecttsgo/effect-fn-opportunity effecttsgo/global-date-in-effect -- sequential SQL migration list.
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

export interface J3Migration {
  readonly id: number;
  readonly name: string;
  readonly run: (sql: SqlClient.SqlClient) => Effect.Effect<void, SqlError.SqlError>;
}

const migration001Foundation: J3Migration = {
  id: 1,
  name: "001_j3_foundation",
  run: (sql) =>
    Effect.gen(function* () {
      yield* sql`
        CREATE TABLE IF NOT EXISTS j3_agents (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          system_prompt TEXT NOT NULL,
          provider_instance_id TEXT,
          model_id TEXT,
          memory_tree_id TEXT NOT NULL,
          turn_budget_per_hour INTEGER NOT NULL DEFAULT 30,
          capabilities_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL
        )
      `;

      yield* sql`
        CREATE TABLE IF NOT EXISTS j3_channels (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          parent_channel_id TEXT,
          t3_thread_id TEXT,
          project_id TEXT,
          title TEXT NOT NULL,
          ping_by_default INTEGER NOT NULL DEFAULT 0,
          user_joined INTEGER NOT NULL DEFAULT 1,
          default_agent_id TEXT,
          max_agent_hops INTEGER NOT NULL DEFAULT 5,
          memory_tree_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `;

      yield* sql`
        CREATE INDEX IF NOT EXISTS idx_j3_channels_kind_updated
        ON j3_channels(kind, updated_at DESC)
      `;

      yield* sql`
        CREATE TABLE IF NOT EXISTS j3_channel_members (
          channel_id TEXT NOT NULL,
          member_kind TEXT NOT NULL,
          member_id TEXT NOT NULL,
          ambient_mode TEXT NOT NULL DEFAULT 'passive',
          last_seen_message_id TEXT,
          PRIMARY KEY (channel_id, member_kind, member_id)
        )
      `;

      yield* sql`
        CREATE TABLE IF NOT EXISTS j3_messages (
          id TEXT PRIMARY KEY,
          seq INTEGER NOT NULL,
          channel_id TEXT NOT NULL,
          sender_kind TEXT NOT NULL,
          sender_id TEXT NOT NULL,
          body TEXT NOT NULL,
          delivery_mode TEXT NOT NULL,
          target_agent_ids_json TEXT NOT NULL DEFAULT '[]',
          visible_to_json TEXT,
          broadcasted_at TEXT,
          hop_count INTEGER NOT NULL DEFAULT 0,
          collapsed_into_ref TEXT,
          created_at TEXT NOT NULL
        )
      `;

      yield* sql`
        CREATE INDEX IF NOT EXISTS idx_j3_messages_channel_seq
        ON j3_messages(channel_id, seq)
      `;

      yield* sql`
        CREATE TABLE IF NOT EXISTS j3_inbox_items (
          id TEXT PRIMARY KEY,
          channel_id TEXT NOT NULL,
          message_id TEXT,
          agent_id TEXT NOT NULL,
          summary TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'unread',
          created_at TEXT NOT NULL
        )
      `;

      yield* sql`
        CREATE TABLE IF NOT EXISTS j3_activity_events (
          id TEXT PRIMARY KEY,
          channel_id TEXT,
          actor TEXT NOT NULL,
          event_type TEXT NOT NULL,
          summary TEXT NOT NULL,
          ref_uri TEXT,
          created_at TEXT NOT NULL
        )
      `;

      yield* sql`
        CREATE TABLE IF NOT EXISTS j3_queued_messages (
          id TEXT PRIMARY KEY,
          channel_id TEXT NOT NULL,
          thread_id TEXT,
          provider_instance_id TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          git_head_sha TEXT,
          workspace_cwd TEXT,
          send_after TEXT,
          retry_count INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          status TEXT NOT NULL DEFAULT 'waiting',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `;

      yield* sql`
        CREATE INDEX IF NOT EXISTS idx_j3_queued_messages_status_send_after
        ON j3_queued_messages(status, send_after)
      `;

      yield* sql`
        CREATE TABLE IF NOT EXISTS j3_optmem_entries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tree_id TEXT NOT NULL,
          idx INTEGER NOT NULL,
          author TEXT NOT NULL,
          content TEXT NOT NULL,
          created_at TEXT NOT NULL,
          UNIQUE(tree_id, idx)
        )
      `;

      yield* sql`
        CREATE TABLE IF NOT EXISTS j3_optmem_nodes (
          tree_id TEXT NOT NULL,
          lo INTEGER NOT NULL,
          hi INTEGER NOT NULL,
          summary TEXT NOT NULL,
          stale INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (tree_id, lo, hi)
        )
      `;

      yield* sql`
        CREATE VIRTUAL TABLE IF NOT EXISTS j3_optmem_fts USING fts5(
          tree_id UNINDEXED,
          idx UNINDEXED,
          content
        )
      `;

      yield* sql`
        CREATE TABLE IF NOT EXISTS j3_artifacts (
          id TEXT PRIMARY KEY,
          slug TEXT NOT NULL UNIQUE,
          channel_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          sync_file_path TEXT,
          updated_by TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `;

      yield* sql`
        CREATE TABLE IF NOT EXISTS j3_artifact_revisions (
          artifact_id TEXT NOT NULL,
          version INTEGER NOT NULL,
          content TEXT NOT NULL,
          author TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (artifact_id, version)
        )
      `;

      yield* sql`
        CREATE TABLE IF NOT EXISTS j3_board_nodes (
          id TEXT PRIMARY KEY,
          board_id TEXT NOT NULL,
          label TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'idea',
          parent_group_id TEXT,
          status TEXT,
          ref_uri TEXT,
          pinned_x REAL,
          pinned_y REAL,
          updated_at TEXT NOT NULL
        )
      `;

      yield* sql`
        CREATE TABLE IF NOT EXISTS j3_board_edges (
          id TEXT PRIMARY KEY,
          board_id TEXT NOT NULL,
          from_node_id TEXT NOT NULL,
          to_node_id TEXT NOT NULL,
          label TEXT
        )
      `;

      yield* sql`
        CREATE TABLE IF NOT EXISTS j3_queue_tasks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          channel_id TEXT NOT NULL,
          title TEXT NOT NULL,
          details TEXT,
          status TEXT NOT NULL DEFAULT 'todo',
          assignee_agent_id TEXT,
          priority INTEGER NOT NULL DEFAULT 0,
          ref_uri TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `;

      yield* sql`
        CREATE TABLE IF NOT EXISTS j3_channel_working_set (
          channel_id TEXT NOT NULL,
          ref_uri TEXT NOT NULL,
          pinned_at TEXT NOT NULL,
          PRIMARY KEY (channel_id, ref_uri)
        )
      `;

      yield* sql`
        CREATE TABLE IF NOT EXISTS j3_entity_links (
          from_uri TEXT NOT NULL,
          to_uri TEXT NOT NULL,
          relation TEXT NOT NULL DEFAULT 'references',
          PRIMARY KEY (from_uri, to_uri, relation)
        )
      `;
    }),
};

const migration002PoliciesAndShelf: J3Migration = {
  id: 2,
  name: "002_j3_policies_and_shelf",
  run: (sql) =>
    Effect.gen(function* () {
      yield* sql`ALTER TABLE j3_channels ADD COLUMN delegation_policy_json TEXT`;
      yield* sql`ALTER TABLE j3_channels ADD COLUMN previous_name TEXT`;
      yield* sql`ALTER TABLE j3_agents ADD COLUMN kind TEXT NOT NULL DEFAULT 'bot'`;
      yield* sql`ALTER TABLE j3_agents ADD COLUMN trigger_spec TEXT`;
      yield* sql`ALTER TABLE j3_agents ADD COLUMN previous_name TEXT`;
      yield* sql`ALTER TABLE j3_channel_working_set ADD COLUMN folder TEXT`;
    }),
};

const migration003RoomWorkersAndAsync: J3Migration = {
  id: 3,
  name: "003_j3_room_workers_and_async",
  run: (sql) =>
    Effect.gen(function* () {
      yield* sql`ALTER TABLE j3_channel_members ADD COLUMN room_thread_id TEXT`;
      yield* sql`ALTER TABLE j3_channel_members ADD COLUMN last_delivered_message_id TEXT`;
      yield* sql`
        CREATE TABLE IF NOT EXISTS j3_scheduled_checks (
          channel_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          due_at TEXT NOT NULL,
          reason TEXT,
          created_at TEXT NOT NULL,
          PRIMARY KEY (channel_id, agent_id)
        )
      `;
    }),
};

const migration004UserProfileAndDmBuffer: J3Migration = {
  id: 4,
  name: "004_j3_user_profile_and_dm_buffer",
  run: (sql) =>
    Effect.gen(function* () {
      yield* sql`
        CREATE TABLE IF NOT EXISTS j3_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `;
      yield* sql`
        CREATE TABLE IF NOT EXISTS j3_dm_buffer (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL,
          body TEXT NOT NULL,
          created_at TEXT NOT NULL
        )
      `;
      yield* sql`
        CREATE INDEX IF NOT EXISTS idx_j3_dm_buffer_thread
        ON j3_dm_buffer(thread_id, created_at)
      `;
    }),
};

const migration005UnifyMemoryTreeIds: J3Migration = {
  id: 5,
  name: "005_j3_unify_memory_tree_ids",
  run: (sql) =>
    Effect.gen(function* () {
      const legacyChannels = yield* sql<{
        readonly id: string;
        readonly memory_tree_id: string;
      }>`
        SELECT id, memory_tree_id FROM j3_channels
        WHERE memory_tree_id LIKE 'mem_chan_%'
          AND memory_tree_id != ('mem_' || id)
      `;

      for (const channel of legacyChannels) {
        const legacyTreeId = channel.memory_tree_id;
        const targetTreeId = `mem_${channel.id}`;
        yield* sql`
          UPDATE OR IGNORE j3_optmem_entries
          SET tree_id = ${targetTreeId}
          WHERE tree_id = ${legacyTreeId}
        `;
        yield* sql`
          UPDATE OR IGNORE j3_optmem_nodes
          SET tree_id = ${targetTreeId}
          WHERE tree_id = ${legacyTreeId}
        `;
        yield* sql`
          DELETE FROM j3_optmem_fts
          WHERE tree_id = ${legacyTreeId}
            AND idx IN (SELECT idx FROM j3_optmem_fts WHERE tree_id = ${targetTreeId})
        `;
        yield* sql`
          UPDATE j3_optmem_fts
          SET tree_id = ${targetTreeId}
          WHERE tree_id = ${legacyTreeId}
        `;
      }

      yield* sql`
        UPDATE j3_channels
        SET memory_tree_id = 'mem_' || id
        WHERE memory_tree_id LIKE 'mem_chan_%'
          AND memory_tree_id != ('mem_' || id)
      `;
    }),
};

const migration006GraphsAndRoutines: J3Migration = {
  id: 6,
  name: "006_j3_graphs_and_routines",
  run: (sql) =>
    Effect.gen(function* () {
      yield* sql`
        CREATE TABLE IF NOT EXISTS j3_graphs (
          id TEXT PRIMARY KEY,
          agent_id TEXT,
          project_id TEXT,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          enabled INTEGER NOT NULL DEFAULT 1,
          kind TEXT NOT NULL DEFAULT 'graph',
          nodes_json TEXT NOT NULL,
          edges_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `;
      yield* sql`
        CREATE TABLE IF NOT EXISTS j3_graph_runs (
          id TEXT PRIMARY KEY,
          graph_id TEXT NOT NULL,
          trigger_kind TEXT NOT NULL,
          status TEXT NOT NULL,
          node_states_json TEXT NOT NULL,
          context_json TEXT NOT NULL,
          started_at TEXT NOT NULL,
          finished_at TEXT,
          error TEXT
        )
      `;
      yield* sql`
        CREATE INDEX IF NOT EXISTS idx_j3_graphs_agent
        ON j3_graphs(agent_id)
      `;
      yield* sql`
        CREATE INDEX IF NOT EXISTS idx_j3_graph_runs_graph_started
        ON j3_graph_runs(graph_id, started_at DESC)
      `;
    }),
};

const migration007ArtifactState: J3Migration = {
  id: 7,
  name: "007_j3_artifact_state",
  run: (sql) =>
    sql`
      CREATE TABLE IF NOT EXISTS j3_artifact_state (
        artifact_id TEXT PRIMARY KEY,
        state_json TEXT NOT NULL DEFAULT '{}',
        state_version INTEGER NOT NULL DEFAULT 0,
        events_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL
      )
    `.pipe(Effect.asVoid),
};

const migration008ChannelArchive: J3Migration = {
  id: 8,
  name: "008_j3_channel_archive",
  run: (sql) => sql`ALTER TABLE j3_channels ADD COLUMN archived_at TEXT`.pipe(Effect.asVoid),
};

const migration009AgentDm: J3Migration = {
  id: 9,
  name: "009_j3_agent_dm",
  run: (sql) =>
    Effect.gen(function* () {
      yield* sql`ALTER TABLE j3_channels ADD COLUMN creator_agent_id TEXT`;
      yield* sql`ALTER TABLE j3_channels ADD COLUMN auto_archive_after_hours REAL`;
    }),
};

export const J3_MIGRATIONS: ReadonlyArray<J3Migration> = [
  migration001Foundation,
  migration002PoliciesAndShelf,
  migration003RoomWorkersAndAsync,
  migration004UserProfileAndDmBuffer,
  migration005UnifyMemoryTreeIds,
  migration006GraphsAndRoutines,
  migration007ArtifactState,
  migration008ChannelArchive,
  migration009AgentDm,
];

export const J3_MIGRATION_HEAD = J3_MIGRATIONS[J3_MIGRATIONS.length - 1]?.id ?? 0;

export const runJ3MigrationList = Effect.fn("J3Migrations.runList")(function* (
  sql: SqlClient.SqlClient,
  migrations: ReadonlyArray<J3Migration>,
) {
  yield* sql`
    CREATE TABLE IF NOT EXISTS j3_schema_migrations (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )
  `;

  const appliedRows = yield* sql<{ readonly id: number }>`
    SELECT id FROM j3_schema_migrations
  `;
  const applied = new Set(appliedRows.map((row) => row.id));

  for (const migration of migrations) {
    if (applied.has(migration.id)) continue;
    const now = new Date().toISOString();
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* migration.run(sql);
        yield* sql`
          INSERT INTO j3_schema_migrations (id, name, applied_at)
          VALUES (${migration.id}, ${migration.name}, ${now})
        `;
      }),
    );
  }
});

export const runJ3Migrations = Effect.fn("J3Migrations.run")(function* (sql: SqlClient.SqlClient) {
  yield* runJ3MigrationList(sql, J3_MIGRATIONS);
});
