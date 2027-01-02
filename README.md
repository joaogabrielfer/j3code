<p align="center">
  <img src="assets/j3/logo.svg" alt="J3 Code" width="64" height="64">
</p>

<h1 align="center">J3 Code</h1>

<p align="center">
  A personal Agent OS for orchestrating multi-agent chats, persistent bots, shared artifacts, spatial idea boards, programmable routine graphs, and project-scoped plugins.
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/j3/screenshot-dark.png">
    <img src="assets/j3/screenshot-light.png" alt="J3 Code showing a multi-agent room beside the Idea Board" width="100%">
  </picture>
</p>

> **Unofficial Fork Notice:** J3 Code is an independent, unofficial fork based on the MIT-licensed source code of T3 Code (and refurnish). It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.

## What's in J3 Code

- **Multi-agent rooms & persistent bots** — Group channels (`#rooms`), direct agent chats, scratch chats, whispers (`@!agent`), two-tier notifications (ambient unread vs. explicit pings), DM buffering, and smart ping-chain cooldowns.
- **Inbox Command Center** — Unified action queue for pings, unread unmuted DMs, pending routine approvals, and a live fleet status pane with collapsible activity log.
- **Artifacts 2.0 & Decisions** — Versioned Markdown, HTML interactive apps (edge-to-edge with persistent `window.j3.state`), specs, code docs, inline chat cards (`j3-card`, `j3-html`), and revision diffs.
- **Idea Board & Routine Graphs** — Infinite pan/zoom canvases for spatial thinking and typed DAG automation routines (`trigger`, `shell`, `agent` with structured JSON output, `condition`, `mcp_tool`, `browser`, `human_approval`, `inbox_notify`, `gpu_lease`) with cron scheduling.
- **Unified Agent Permissions & OptMem** — Hierarchical agent memory (`memo_*` local + global trees), configurable global & per-agent permission defaults with native approval prompts, and automatic `#subagents` coordination rooms.
- **Extensible Plugin System** — Discoverable global (`~/.j3/plugins`) and project-local (`.j3/plugins`) plugins with a sandboxed `window.j3` SDK (`api`, `sendToChat`, `openRef`, `storage`, live theme sync) and optional localhost backend proxy.

## Development

Install [Vite+](https://viteplus.dev/guide/), then:

```sh
vp install
vp run dev
```

Build the web + server bundle:

```sh
vp run --filter t3 build
```

Run checks and targeted tests:

```sh
vp run check <paths>
vp test run <test-files>
```

## License & Attribution

Source code is licensed under [MIT](LICENSE). See [THIRD-PARTY.md](THIRD-PARTY.md) for third-party notices and [TRADEMARK.md](TRADEMARK.md) for upstream trademark rules.
