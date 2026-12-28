# J3 Code — Design Note & Implementation Plan

> [!NOTE]
> **Base Repository**: [j3-code](/home/joaogabriel/personal/programming/projects/j3-code) (forked from custom T3 Code).
> **Positioning**: A personal power-tool **Agent OS** first, architected cleanly enough to become a product later. Built as a first-class fork of the full Effect-TS T3 Code monorepo (backend + contracts + MCP gateway + custom frontend), **not** a mere frontend skin.

---

## 1. System Architecture

J3 Code builds on top of the existing T3 Code monorepo (`apps/server`, `apps/web`, `apps/desktop`, `packages/contracts`) while isolating all J3-specific state and services so upstream merges stay painless and **T3 Code Mobile** remains a working fallback.

```mermaid
flowchart TB
  subgraph Clients["Clients"]
    Web["J3 Code Frontend (Web / Desktop / PWA)\nCustom UI + Vimium + Plugin Dock"]
    Mobile["Official T3 Code Mobile\n(Graceful Fallback via T3 Connect / Tailscale)"]
  end

  subgraph Server["J3 Code Server (Effect-TS)"]
    RPC["RPC & WS Layer\nExisting T3 RPCs + Additive j3.* RPCs\nClient Capability Negotiation"]
    Proj["T3 Mobile Projection Layer\n# Inbox Virtual Thread + Group Chat Projection"]
    J3Core["J3 Core Services\nChannels • Bots • Cursors • Hop Guards\nUsage-Reset Queue • Activity Digest"]
    MCP["Local MCP Gateway\nj3-channels • j3-memory (OptMem)\nj3-artifacts • j3-boards • j3-queues"]
    T3Core["Upstream T3 Runtime\nOrchestrationEventStore • UsageLimitsIngestion\nScheduledTasks • Workflows • WorktreeMcp"]
  end

  subgraph Storage["Dual SQLite Persistence"]
    T3DB[("statev2.sqlite\n(Upstream T3 Migrations)")]
    J3DB[("j3.sqlite\n(J3 Migrations — Zero Collisions)")]
  end

  subgraph Providers["Agent Providers"]
    Std["Standard Providers\nClaude Code • Codex • Antigravity • Pi"]
    Auto["Autolith Super-Provider\n(Capability-Gated: Live REPL, RLM, Datalog)"]
  end

  Web --> RPC
  Mobile --> RPC
  RPC --> Proj
  RPC --> J3Core
  RPC --> T3Core
  J3Core <--> T3Core
  J3Core --> J3DB
  T3Core --> T3DB
  MCP --> J3DB
  T3Core --> Std
  T3Core --> Auto
  Std <--> MCP
  Auto <--> MCP
```

### Key Architectural Principles

1. **Separate `j3.sqlite` DB**: Keeping J3 tables (`j3_*`) in a dedicated `j3.sqlite` database alongside upstream T3's `statev2.sqlite` eliminates migration number collisions on upstream pulls.
2. **Additive HTTP & Contracts Surface**: Never break existing T3 RPCs. J3 endpoints live under `/api/j3/*` in [J3HttpRoutes.ts](/home/joaogabriel/personal/programming/projects/j3-code/apps/server/src/j3/J3HttpRoutes.ts) with Effect Schema contracts in [j3.ts](/home/joaogabriel/personal/programming/projects/j3-code/packages/contracts/src/j3.ts) and web client [j3Api.ts](/home/joaogabriel/personal/programming/projects/j3-code/apps/web/src/j3/j3Api.ts).
3. **MCP-First Agency**: Every workspace primitive (channels, bots, OptMem memory, artifacts, semantic boards, todo queues, working set, local project moves) is exposed via the unified J3 MCP toolkit ([tools.ts](/home/joaogabriel/personal/programming/projects/j3-code/apps/server/src/mcp/toolkits/j3/tools.ts), [handlers.ts](/home/joaogabriel/personal/programming/projects/j3-code/apps/server/src/mcp/toolkits/j3/handlers.ts)), so Claude Code, Codex, Antigravity, OpenCode, and Autolith all get first-class access with zero provider lock-in.

---

## 2. Core Primitives & UX Design

### A. Unified Channels ("Everything is a Group Chat")

All conversations share one `Channel` primitive:

- **`direct` (1:1)**: 2 members (You + 1 Agent), `ping_by_default = true`. Maps 1:1 to a native T3 thread.
- **`group`**: Multi-agent room, `ping_by_default = false`. You are just another member of the chat.
- **`subagent`**: Nested inner chat spawned by an agent. Visible in the channel tree so you can watch without being pinged; `user_joined = false` until you click **Join**.
- **`scratch` (Quick Side-Chat)**: Hotkey-summoned ephemeral drawer/modal (no worktree, hidden from T3 Mobile) with 1-click **Promote** into a full `direct`/`group` channel with project & optional git worktree.

#### Message Delivery & Context Cursors

| Mode             | Syntax                       | Who Sees It            | Who Wakes Up                                                     | Token Cost for Others                     |
| :--------------- | :--------------------------- | :--------------------- | :--------------------------------------------------------------- | :---------------------------------------- |
| **Ambient**      | Plain message (in `group`)   | Everyone               | Nobody by default (opt-in `active` watcher rule with `NO_REPLY`) | **0 tokens** (buffered in read cursor)    |
| **Public Ping**  | `@agent`                     | Everyone               | Targeted `@agent` immediately                                    | **0 tokens** (buffered in read cursor)    |
| **Whisper Ping** | `@agent!` or `Ctrl-w` toggle | Only `@agent` + sender | Targeted `@agent` immediately                                    | Hidden unless retroactively **Broadcast** |

- **Per-Agent Read Cursors (`last_seen_message_id`)**: When `@agent` wakes up, the server builds a compact delta digest of all visible messages since its cursor (tagged `[ambient]`, `[ping]`, `[shared whisper]`) and advances the cursor. Retroactively clicking **"Broadcast to room"** on a whisper clears `visible_to` so other agents pick it up automatically on their next delta.
- **Loop & Collision Guards**:
  - Agent-to-agent pings carry a `hop_count` (default max `5` without a human message). Hitting the cap pauses the chain and pings **`# Inbox`**.
  - Per-agent hourly turn budget (`turn_budget_per_hour`).
  - Channel write lock: 1 active writer per worktree; parallel writers auto-spin child worktrees via `WorktreeMcpService`.
- **Thread Delegation Policies ("Subagent Control Deck") & Same-Level Sibling Threads**:
  - Each channel carries a `delegation_policy_json` override (inheriting Project → Global defaults) exposed via a physical control popover (`Solo` / `Flash Swarm` / `Worktree Squad` presets + dials for mode, default worker bot or provider/model + allowlist, max parallel, max depth, isolation, oversight stance, and sibling-thread creation).
  - Controls compile into a compact `<delegation_policy>` prompt block **and** are hard-enforced by `ChannelOrchestratorService`.
  - **Same-Level Sibling Threads** (`parent_channel_id = NULL`, linked via `j3_entity_links` with `relation = 'spawned_sibling'`) let an agent spin off independent top-level tracks (Off / Propose to `# Inbox` / Auto-create) without cluttering subagent inner-chats.

### B. Attention Model: `# Inbox` vs. `Activity Digest`

- **`# Inbox` (Action Needed)**: Populated _only_ when an agent explicitly calls `inbox_ping_user`, requests approval, or hits a hop-limit.
- **`Activity Digest` (Passive FYI)**: Calm chronological feed of what happened while you were away (routines finished, artifacts updated, board nodes added, queue tasks completed).

### C. Persistent Agents (Bots) + OpenBot Automation

- **Persistent Agents (`j3_agents`)**: Named identities decoupled from threads (role/system prompt, default provider/model, memory namespace, turn budget, capabilities).
- **Routines** (single-agent): Cron, interval, or webhook triggers built directly on `apps/server/src/scheduledTasks/` that wake a specific bot in its channel.
- **Graphs / Workflows** (multi-agent): Declarative JSON/YAML DAGs built on `apps/server/src/workflows/` (agent steps, conditionals, human-approval gates) editable by both agents and a visual graph UI.

### D. Three-Layer Knowledge Model

1. **OptMem Hierarchical Binary-Tree Memory** (Victor Taelin-inspired):
   - Append-only atomic notes (≤280 chars) + power-of-2 cached hierarchical summary nodes in `j3.sqlite` (with optional `LOG.txt` export).
   - **Scopes**: Per-agent personal tree + per-project/channel shared tree + binary-tree compression for long-running channel histories.
   - **6 MCP Tools**: `memo_wake`, `memo_note`, `memo_nap`, `memo_recall` (regex + FTS5), `memo_zoom(lo, hi)`, `memo_forget(lo, hi)`.
   - **Background `memo_nap`**: Runs automatically as a cheap/fast background routine when a power-of-2 block fills up—never interrupting your main coding agent.
   - **Memory Inspector Plugin**: Visual tree pane to browse, zoom, edit, or forget memory nodes.
2. **Living Artifacts (SQLite-Backed + Semantic Tools)**:
   - Mutable, versioned (`expected_version` optimistic locking), provider-agnostic documents (`markdown`, `code`, `design`, `spec`) pinned to a channel. Claude Artifacts becomes just one renderer.
   - Escape hatch: 1-click **"Sync / Export to file"** when you want an artifact committed to a repo or opened in Neovim.
   - **`/distill`**: Compresses a noisy multi-message debate into a Living Artifact or Board nodes and collapses the old discussion behind a link.
3. **Excalidraw Semantic Idea Boards & Agent Todo Queues**:
   - **Never make LLMs write raw Excalidraw pixel JSON.** Store a semantic graph in `j3.sqlite` (`nodes`, `edges`, `groups`, `status`, `ref_id`) and expose semantic MCP tools (`board_add_node`, `board_connect`, `board_group`, `board_update_node`).
   - Compile into Excalidraw via deterministic auto-layout (`elkjs` / `dagre`), **preserving any `(x, y)` coordinates manually dragged by the user**.
   - **Agent Todo / Queue Board**: Shared task queue (`queue_list`, `queue_add`, `queue_claim`, `queue_update`) for multi-agent self-organization.

### E. Cohesion Glue: Universal Refs, Channel Working Set & Parked Shelf

- **Universal Short Refs**: Every entity has a stable short URI (`art:auth-spec`, `task:14`, `board:arch/n3`, `mem:42`, `chan:backend`). Clicking any ref jumps straight to that pane; agents get `ref_backlinks` to trace decision lineage.
- **Channel Working Set & Parked Shelf**: Each channel can quietly **park / dock** artifacts, plugins, or grouped folders of them (e.g. a `Plans/` folder containing `art:j3-spec` + `board:arch`) in a non-intrusive compact tray/popover in the channel header. Agents receive a tiny **table of contents** (titles, IDs, versions—not full blobs) in their prompt context, while you get 1-click access without cluttering the chat or sidebar.
- **Self-Naming in `kebab-case`**: Both persistent agents and group channels can pick and update their own `kebab-case` names (with a subtle rename trail) as their role evolves.
- **Tactile Desktop Craft & Motion Standard**: Event-driven, spring-calibrated micro-interactions (morphing status/delegation icons that transform into the selected preset, scrubbable detent dials for concurrency/effort, smooth layout-preset transitions between `Focus` / `Split` / `Canvas`)—always zero idle repaints so GPU usage stays flat at rest.

### F. Power-User Ergonomics

- **Vim Keybinds**: Keep aligned with your current frontend ([VimiumNavigation.tsx](/home/joaogabriel/personal/programming/projects/j3-code/apps/web/src/components/VimiumNavigation.tsx)) for now; dedicated Vim-motions overhaul deferred to a later focused pass.
- **Silent `Tab`-Complete (`/` and `@`)**:
  - `/` = unified skills + snippets (e.g. `/rs<Tab>` → Rust fenced codeblock with cursor inside; `/review<Tab>` → skill).
  - `@` = agent/member pings (never files).
  - **No popup spam on keypress**: `Tab` with 1 match expands/inserts immediately; >1 match opens a compact inline picker (`Enter` selects, `Esc` dismisses). Inside fenced codeblocks, `Tab` always indents.
- **Default Projects Dir & Directory-Optional J3 Projects**: A J3 Project is a first-class container for associating agents, channels, settings, OptMem, and parked shelves—it does **not** require a local filesystem directory (e.g. conceptual projects like `life-ops` or `research`), while code projects optionally attach `defaultDir` (resolved under `defaultProjectsDirectory`) and `repoUrl`.
- **"Send When Usage Resets"**: Outbound queue reading reset timestamps from [ProviderUsageLimitsIngestion.ts](/home/joaogabriel/personal/programming/projects/j3-code/apps/server/src/provider/ProviderUsageLimitsIngestion.ts) with a **+60s buffer**, backoff retry, `git HEAD` drift check, and Cancel / Edit / Send Now controls.

### G. Autolith "Super-Provider"

- Implemented as a standard provider driver (`apps/server/src/provider/Drivers/AutolithDriver.ts`) advertising `capabilities: ['live_repl', 'rlm_explorer', 'symbolic_memory']`.
- `@autolith` is just a Persistent Agent you can invite into any channel alongside `@claude` or `@codex`.
- Its presence in a channel automatically mounts the capability-gated **Live REPL**, **RLM Explorer**, and **Datalog Memory** tabs in the plugin dock, and bridges Autolith's memory/REPL via MCP so subscription-backed agents can query it.

### H. T3 Connect & T3 Code Mobile Fallback

- **Transport**: Pluggable (`LAN / Tailscale` default, `T3 Connect` / self-hosted `infra/relay` or `Radius` optional).
- **Client Detection**: J3 frontend sends `x-client-capabilities: j3`. Clients without it (official **T3 Code Mobile**) receive:
  - `direct` channels → native 1:1 threads.
  - `group` channels → projected threads with `[AgentName]:` prefixes; inline `@agent` parsed from plain text; un-pinged mobile messages route to `default_agent_id`.
  - `# Inbox` → pinned virtual thread; replying there routes back to the originating channel/agent.
  - `scratch` side-chats → hidden until promoted.

---

## 3. `j3.sqlite` Schema Blueprint

```sql
-- 1. Persistent Agents
CREATE TABLE j3_agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  system_prompt TEXT NOT NULL,
  provider_instance_id TEXT,
  model_id TEXT,
  memory_tree_id TEXT NOT NULL,
  turn_budget_per_hour INTEGER NOT NULL DEFAULT 30,
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

-- 2. Unified Channels & Membership (with per-agent read cursors)
CREATE TABLE j3_channels (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                 -- 'direct' | 'group' | 'subagent' | 'scratch'
  parent_channel_id TEXT,
  t3_thread_id TEXT,                  -- NULL for scratch; linked for 1:1 & T3 Mobile projection
  project_id TEXT,
  title TEXT NOT NULL,
  ping_by_default INTEGER NOT NULL DEFAULT 0,
  user_joined INTEGER NOT NULL DEFAULT 1,
  default_agent_id TEXT,
  max_agent_hops INTEGER NOT NULL DEFAULT 5,
  memory_tree_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE j3_channel_members (
  channel_id TEXT NOT NULL,
  member_kind TEXT NOT NULL,          -- 'user' | 'agent'
  member_id TEXT NOT NULL,
  ambient_mode TEXT NOT NULL DEFAULT 'passive', -- 'passive' | 'active'
  last_seen_message_id TEXT,
  PRIMARY KEY (channel_id, member_kind, member_id)
);

-- 3. Messages (Ambient / Ping / Whisper + Retroactive Broadcast)
CREATE TABLE j3_messages (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL,
  channel_id TEXT NOT NULL,
  sender_kind TEXT NOT NULL,          -- 'user' | 'agent' | 'system'
  sender_id TEXT NOT NULL,
  body TEXT NOT NULL,
  delivery_mode TEXT NOT NULL,        -- 'ambient' | 'ping' | 'whisper'
  target_agent_ids_json TEXT NOT NULL DEFAULT '[]',
  visible_to_json TEXT,               -- NULL = everyone; JSON array = whisper scope
  broadcasted_at TEXT,
  hop_count INTEGER NOT NULL DEFAULT 0,
  collapsed_into_ref TEXT,            -- set by /distill
  created_at TEXT NOT NULL
);
CREATE INDEX idx_j3_messages_channel_seq ON j3_messages(channel_id, seq);

-- 4. Attention: Inbox (action) & Activity Digest (FYI)
CREATE TABLE j3_inbox_items (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  message_id TEXT,
  agent_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unread', -- 'unread' | 'read' | 'resolved'
  created_at TEXT NOT NULL
);

CREATE TABLE j3_activity_events (
  id TEXT PRIMARY KEY,
  channel_id TEXT,
  actor TEXT NOT NULL,
  event_type TEXT NOT NULL,           -- 'routine_run' | 'artifact_updated' | 'board_updated' | 'task_done'
  summary TEXT NOT NULL,
  ref_uri TEXT,
  created_at TEXT NOT NULL
);

-- 5. Usage-Reset Outbound Queue
CREATE TABLE j3_queued_messages (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  provider_instance_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  git_head_sha TEXT,                  -- drift detection before firing
  send_after TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'waiting', -- 'waiting' | 'paused_drift' | 'sent' | 'cancelled'
  created_at TEXT NOT NULL
);

-- 6. OptMem Binary-Tree Memory (Personal, Project/Channel, & Chat History)
CREATE TABLE j3_optmem_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tree_id TEXT NOT NULL,
  idx INTEGER NOT NULL,               -- 0-based monotonic index within tree
  author TEXT NOT NULL,
  content TEXT NOT NULL,              -- <= 280 chars atomic note
  created_at TEXT NOT NULL,
  UNIQUE(tree_id, idx)
);

CREATE TABLE j3_optmem_nodes (
  tree_id TEXT NOT NULL,
  lo INTEGER NOT NULL,
  hi INTEGER NOT NULL,                -- power-of-2 span [lo, hi]
  summary TEXT NOT NULL,
  stale INTEGER NOT NULL DEFAULT 0,   -- set by memo_forget
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tree_id, lo, hi)
);

CREATE VIRTUAL TABLE j3_optmem_fts USING fts5(
  tree_id UNINDEXED, idx UNINDEXED, content
);

-- 7. Living Artifacts (SQLite-backed + versioned)
CREATE TABLE j3_artifacts (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,          -- e.g. 'auth-spec' -> ref 'art:auth-spec'
  channel_id TEXT NOT NULL,
  kind TEXT NOT NULL,                 -- 'markdown' | 'code' | 'design' | 'spec'
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  sync_file_path TEXT,                -- optional repo file export path
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE j3_artifact_revisions (
  artifact_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  content TEXT NOT NULL,
  author TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (artifact_id, version)
);

-- 8. Excalidraw Semantic Boards & Agent Todo Queues
CREATE TABLE j3_board_nodes (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL,
  label TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'idea',  -- 'idea' | 'component' | 'decision' | 'question' | 'group'
  parent_group_id TEXT,
  status TEXT,
  ref_uri TEXT,                       -- optional link to art:/task:/file:
  pinned_x REAL,                      -- NULL = auto-layout; non-NULL = user-dragged position
  pinned_y REAL,
  updated_at TEXT NOT NULL
);

CREATE TABLE j3_board_edges (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL,
  from_node_id TEXT NOT NULL,
  to_node_id TEXT NOT NULL,
  label TEXT
);

CREATE TABLE j3_queue_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id TEXT NOT NULL,
  title TEXT NOT NULL,
  details TEXT,
  status TEXT NOT NULL DEFAULT 'todo', -- 'todo' | 'claimed' | 'blocked' | 'done'
  assignee_agent_id TEXT,
  priority INTEGER NOT NULL DEFAULT 0,
  ref_uri TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 9. Channel Working Set & Universal Link Graph
CREATE TABLE j3_channel_working_set (
  channel_id TEXT NOT NULL,
  ref_uri TEXT NOT NULL,              -- 'art:...', 'board:...', 'queue:...'
  pinned_at TEXT NOT NULL,
  PRIMARY KEY (channel_id, ref_uri)
);

CREATE TABLE j3_entity_links (
  from_uri TEXT NOT NULL,
  to_uri TEXT NOT NULL,
  relation TEXT NOT NULL DEFAULT 'references',
  PRIMARY KEY (from_uri, to_uri, relation)
);
```

---

## 4. Modular Plugin Architecture & Plugin Catalog

Inspired by **Pi Roam**, everything beyond core messaging and agent orchestration lives as a **Plugin**. Every plugin implements one clean TypeScript contract (`J3Plugin`):

- **`id` & `requiresCapabilities`**: Optional capability gating (e.g. `['live_repl']` so Autolith panes only mount when `@autolith` is present).
- **`surface`**: Dockable React pane/tab mounted in the channel's side dock (or fullscreen).
- **`mcpToolkit`**: Auto-registered local MCP tools so _all_ providers can read and mutate the plugin's state.
- **`store`**: Tables in `j3.sqlite` (or lightweight JSON/KV namespace) + reactive RPC subscriptions.
- **`refPrefix`**: Short URI scheme (e.g. `art:`, `board:`, `task:`, `design:`, `adr:`) integrated with Universal Refs and the Channel Working Set.

_(Start with in-repo plugins behind this interface; only add dynamic third-party loading/sandboxing if J3 Code becomes a public product.)_

### Planned Core Plugins (From Your Notes)

1. **Markdown Editor / Visualizer (`art:`)**: Split live-preview editor (CodeMirror 6 + Mermaid/LaTeX/rich codeblock actions) backed by Living Artifacts, with diff history and optional repo file sync.
2. **Excalidraw Semantic Idea Board (`board:`)**: Agent-friendly mind-mapping & architecture canvas. Agents mutate a semantic graph via MCP (`board_add_node`, `board_connect`, `board_group`), compiled into Excalidraw via auto-layout while preserving your manually dragged positions.
3. **Agent Todo / Queue Organizer (`task:`)**: Shared Kanban & priority queue where persistent bots claim tasks, mark blockers, and hand off work across channels.
4. **Integrated Design App (`design:`)**: Live interactive UI/component playground (HTML/React/Tailwind preview + variant comparison + visual annotations). Instead of posting 10 chat iterations, agents patch a living design artifact in place while you inspect, annotate, or toggle breakpoints live.
5. **OptMem Tree Inspector (`mem:`)**: Visual binary-tree browser to inspect, search, zoom into, edit, or `forget` personal and project memories.
6. **Routines & DAG Graph Studio (`flow:`)**: OpenBot-style visual workflow canvas and cron/trigger monitor wired to `scheduledTasks` and `workflows`.
7. **Autolith Suite _(Capability-Gated)_**: **Live SBCL REPL**, **RLM Large-Context Explorer**, and **Datalog Symbolic Memory Inspector**—automatically lit up whenever `@autolith` joins a channel.

### Additional High-Leverage Plugin Ideas

8. **Diff & Review Bench (`review:`)**: Multi-agent code review surface on top of a channel's worktree. `@reviewer` / `@security` attach inline line-comments to hunks; you approve/reject, and `@coder` fixes only what's flagged—keeping chat clean.
9. **Decision Log / ADR Ledger (`adr:`)**: Structured timeline of architectural decisions auto-linked to `/distill` summaries, Excalidraw nodes, and git commits so new agents always know _why_ a choice was made.
10. **Polyglot Scratchpad / Live Runner (`run:`)**: Lightweight execution pane (TS/Python/Rust/Bash/SQL) for quick one-off probes, tables, and charts—a lighter cousin of Autolith's REPL that works for _every_ provider.
11. **Context & Token X-Ray (`xray:`)**: Live debugger for multi-agent channels showing each bot's active Working Set, OptMem `wake` size, unread ambient cursor, turn budget, hop count, and usage-reset countdown.
12. **Quick Capture / Brain-Dump Bridge**: Hotkey-triggered voice or raw text capture that a background bot turns into Idea Board nodes, OptMem notes, or Queue tasks without interrupting your active chat.
13. **External Channel Bridges**: Optional plugins piping GitHub PR comments, Linear issues, Telegram, or Discord into a J3 Channel or `# Inbox` so external events wake the right persistent bot.

---

## 5. MCP Toolkit & HTTP Surface

All J3 MCP tools live in `apps/server/src/mcp/toolkits/j3/{tools,handlers}.ts` (33 tools):

| Area                   | Tools Exposed to All Agents                                                                                                                                                                                             |
| :--------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Channels & Bots**    | `channel_read`, `channel_check_unread`, `schedule_check_inbox`, `channel_post`, `channel_create`, `channel_add_member`, `channel_broadcast_whisper`, `bot_make`, `bot_remove`, `inbox_ping_user`, `distill_to_artifact` |
| **Memory (OptMem)**    | `memo_wake`, `memo_note`, `memo_nap` (optional args for auto-summary), `memo_recall`, `memo_zoom`, `memo_forget`                                                                                                        |
| **Artifacts**          | `artifact_create`, `artifact_read`, `artifact_patch` (with `expectedVersion`), `artifact_history`, `artifact_export`                                                                                                    |
| **Semantic Boards**    | `board_read`, `board_edit` (batch add/update/connect/group/remove with server-side deterministic layout; Excalidraw canvas upgrade planned)                                                                             |
| **Todo Queues**        | `queue_list`, `queue_add`, `queue_claim`, `queue_update`                                                                                                                                                                |
| **Refs & Working Set** | `working_set_list`, `working_set_pin`, `working_set_unpin`, `ref_backlinks`                                                                                                                                             |
| **Workspace**          | `thread_move_project` (local project or scratch move, deferring cleanly if the calling thread is mid-turn)                                                                                                              |

All corresponding UI mutations & reads live under `/api/j3/*` in `apps/server/src/j3/J3HttpRoutes.ts` (with `x-client-capabilities: j3` detection for T3 Mobile fallback).

---

## 6. Phased Vibecoding Implementation Plan

### Phase 1 — Foundation, Ergonomics & Usage-Reset Queue _(Est: 1–2 days)_

- **Backend**:
  - Add `apps/server/src/j3/` module + `j3.sqlite` Effect Migrator (schema tables above).
  - Add `defaultProjectsDir` setting to server settings.
  - Implement `UsageResetQueueService` wired into `ProviderUsageLimitsIngestion` (+60s jitter, backoff, `git HEAD` drift check).
  - Add `scratch` channel creation & **Promote** RPC (promotes to real project/worktree + T3 thread).
- **Frontend**:
  - Silent `Tab`-complete engine in [ChatComposer.tsx](/home/joaogabriel/personal/programming/projects/j3-code/apps/web/src/components/chat/ChatComposer.tsx) for `/` (skills + snippets like `/rs<Tab>`) and `@` (agent pings, never files).
  - Hotkey-summoned Quick Side-Chat drawer with **Promote** button.
  - **"Send when usage resets"** toggle & queued message badge (Cancel / Send Now / Edit).
- **Done when**: You can summon a scratch chat, use `/rs<Tab>` cleanly without popup spam, promote it to your default projects dir, and queue a message for quota reset.

### Phase 2 — Channels, Persistent Bots, `# Inbox` & T3 Mobile Fallback _(Est: 3–5 days)_

- **Backend**:
  - `ChannelOrchestratorService`: `direct` / `group` / `subagent` channels, per-agent read cursors (`last_seen_message_id`), delta digest compiler, ambient (`passive`/`active`) + `@agent` public ping + `@agent!` whisper + retroactive broadcast.
  - Loop & collision guards (`hop_count`, turn budgets, single-writer lock + child worktrees).
  - `j3-channels` MCP toolkit + `OrchestrationEventStore` sync subscriber.
  - **T3 Mobile Projection Layer**: `[AgentName]:` group projection, inline `@agent` parsing, default-agent routing, and virtual pinned `# Inbox` thread.
- **Frontend**:
  - Persistent Agents manager + Group Chat UI (ambient vs. ping vs. whisper styling, 1-click **Broadcast**, nested subagent tree with **Join**).
  - Dedicated **`# Inbox`** and **`Activity Digest`** views.
- **Done when**: 2+ persistent bots collaborate in a group chat without looping, whisper + retroactive broadcast works, subagent inner chats let you watch & Join, and `# Inbox` works seamlessly from T3 Code Mobile.

### Phase 3 — OptMem, Living Artifacts, Excalidraw Boards & Plugin Dock _(Est: 3–5 days)_

- **Backend**:
  - `OptMemService` + `j3-memory` MCP toolkit (personal + project/channel trees + automatic background `memo_nap` routine).
  - `ArtifactService` (`j3-artifacts`), `SemanticBoardService` (`j3-boards`), `QueueService` (`j3-queues`), `RefGraphService` (`j3-refs`), and `/distill`.
- **Frontend**:
  - Dockable **Plugin Surface Host** + Channel Working Set pinned bar + clickable `art:`/`task:`/`board:` refs.
  - First 4 built-in plugins: **Markdown Editor/Visualizer**, **Excalidraw Semantic Board** (with `elkjs`/`dagre` auto-layout + user-dragged pin preservation), **Agent Todo/Queue Board**, and **OptMem Tree Inspector**.
- **Done when**: Agents maintain long-term OptMem memory across fresh sessions, edit living specs in place, and organize architecture diagrams on a live Excalidraw canvas.

### Phase 4 — OpenBot Routines & Visual Graphs _(Est: 2–3 days)_

- **Backend**:
  - Bind Persistent Agents + Channels to `apps/server/src/scheduledTasks/` (**Routines**) and `apps/server/src/workflows/` (**Declarative DAG Graphs**).
  - Feed routine/graph completions into `Activity Digest` and approvals/errors into `# Inbox`.
- **Frontend**:
  - Routines scheduler panel + visual DAG Graph editor/monitor.
- **Done when**: Bots run scheduled routines and multi-agent approval graphs autonomously without spamming your main chats.

### Phase 5 — Autolith Super-Provider & Polish _(Est: 2–4 days)_

- **Backend**:
  - `AutolithDriver` advertising `live_repl`, `rlm_explorer`, `symbolic_memory`.
  - MCP bridge exposing Autolith's REPL/Datalog memory to Claude/Codex agents in the same channel.
- **Frontend**:
  - Capability-gated **Live REPL**, **RLM Explorer**, and **Datalog Memory** plugin panes.
  - Dedicated Vim-motions polish pass + responsive PWA polish for mobile.
- **Done when**: `@autolith` and `@claude` collaborate in the same group chat, with Autolith's live REPL and symbolic tools lighting up automatically in the plugin dock.
