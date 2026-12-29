// oxlint-disable effecttsgo/node-builtin-import -- Tests write exported artifacts to a temp directory.
// oxlint-disable t3code/no-manual-effect-runtime-in-tests -- Tests use vite-plus/test and provide layers directly.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { describe, expect, it } from "vite-plus/test";

import { ArtifactService, layer as artifactLayer } from "./ArtifactService.ts";
import { layer as inboxLayer } from "./InboxActivityService.ts";
import { RefGraphService, layer as refGraphLayer } from "./RefGraphService.ts";
import { j3TurnContext } from "./threadContext.ts";
import { J3Database, layerMemory } from "./persistence/J3Database.ts";

const baseLayer = Layer.mergeAll(inboxLayer, refGraphLayer).pipe(Layer.provideMerge(layerMemory));
const testLayer = artifactLayer.pipe(Layer.provideMerge(baseLayer));

describe("ArtifactService and RefGraphService", () => {
  it("creates artifacts, auto-pins them, enforces optimistic locking, and keeps revision history", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const artifacts = yield* ArtifactService;
        const refGraph = yield* RefGraphService;

        const created = yield* artifacts.createArtifact({
          channelId: "chan_1",
          title: "Architecture Notes",
          content: "# v1",
          author: "architect",
        });

        expect(created.slug).toBe("architecture-notes");
        expect(created.kind).toBe("markdown");
        expect(created.version).toBe(1);
        expect(created.syncFilePath).toBeNull();

        const workingSet = yield* refGraph.listWorkingSet("chan_1");
        const pinned = workingSet.find((item) => item.refUri === `art:${created.slug}`);
        expect(pinned).toBeDefined();
        expect(pinned?.title).toBe("Architecture Notes");
        expect(pinned?.kind).toBe("markdown");
        expect(pinned?.version).toBe(1);

        const conflictExit = yield* Effect.exit(
          artifacts.patchArtifact({
            idOrSlug: created.slug,
            expectedVersion: 2,
            content: "# conflict",
          }),
        );
        expect(conflictExit._tag).toBe("Failure");

        const patched = yield* artifacts.patchArtifact({
          idOrSlug: created.slug,
          expectedVersion: 1,
          title: "Architecture Notes v2",
          content: "# v2",
          author: "architect",
        });
        expect(patched.version).toBe(2);
        expect(patched.title).toBe("Architecture Notes v2");
        expect(patched.content).toBe("# v2");

        const revisions = yield* artifacts.listRevisions(created.id);
        expect(revisions.map((revision) => revision.version)).toEqual([2, 1]);
        expect(revisions[0]?.content).toBe("# v2");
        expect(revisions[1]?.content).toBe("# v1");

        const duplicateSlugArtifact = yield* artifacts.createArtifact({
          channelId: "chan_1",
          title: "Architecture Notes",
          content: "# duplicate",
        });
        expect(duplicateSlugArtifact.slug).not.toBe(created.slug);
        expect(duplicateSlugArtifact.slug.startsWith("architecture-notes-")).toBe(true);
      }).pipe(Effect.provide(testLayer)),
    );
  });

  it("rejects concurrent patches at the same expected version atomically", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const artifacts = yield* ArtifactService;
        const created = yield* artifacts.createArtifact({
          channelId: "chan_race",
          title: "Race Target",
          content: "# v1",
        });

        const results = yield* Effect.all(
          [
            Effect.exit(
              artifacts.patchArtifact({
                idOrSlug: created.id,
                expectedVersion: 1,
                content: "# first",
                author: "alice",
              }),
            ),
            Effect.exit(
              artifacts.patchArtifact({
                idOrSlug: created.id,
                expectedVersion: 1,
                content: "# second",
                author: "bob",
              }),
            ),
          ],
          { concurrency: 2 },
        );

        expect(results.filter((result) => result._tag === "Success")).toHaveLength(1);
        expect(results.filter((result) => result._tag === "Failure")).toHaveLength(1);

        const stored = yield* artifacts.getArtifact(created.id);
        expect(stored?.version).toBe(2);
        const revisions = yield* artifacts.listRevisions(created.id);
        expect(revisions.map((revision) => revision.version)).toEqual([2, 1]);
      }).pipe(Effect.provide(testLayer)),
    );
  });

  it("migrates artifact kind from markdown to html while preserving slug and revision history", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const artifacts = yield* ArtifactService;
        const created = yield* artifacts.createArtifact({
          channelId: "chan_kind",
          title: "Demo Page",
          content: "# Markdown version",
          author: "writer",
        });

        const converted = yield* artifacts.patchArtifact({
          idOrSlug: created.slug,
          expectedVersion: 1,
          kind: "html",
          content: "<!doctype html><h1>HTML version</h1>",
          author: "designer",
        });

        expect(converted.id).toBe(created.id);
        expect(converted.slug).toBe(created.slug);
        expect(converted.kind).toBe("html");
        expect(converted.version).toBe(2);

        const stored = yield* artifacts.getArtifact(created.slug);
        expect(stored?.kind).toBe("html");
        expect(stored?.content).toBe("<!doctype html><h1>HTML version</h1>");

        const revisions = yield* artifacts.listRevisions(created.id);
        expect(revisions.map((revision) => revision.version)).toEqual([2, 1]);
        expect(revisions[0]?.content).toBe("<!doctype html><h1>HTML version</h1>");
        expect(revisions[1]?.content).toBe("# Markdown version");
      }).pipe(Effect.provide(testLayer)),
    );
  });

  it("persists artifact state patches and event history", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const artifacts = yield* ArtifactService;
        const created = yield* artifacts.createArtifact({
          channelId: "chan_state",
          title: "Stateful Widget",
          content: "<h1>Widget</h1>",
          kind: "html",
        });

        const initial = yield* artifacts.getArtifactState(created.slug);
        expect(initial).toEqual({
          artifactId: created.id,
          state: {},
          stateVersion: 0,
          events: [],
          updatedAt: null,
        });

        const first = yield* artifacts.patchArtifactState(created.slug, {
          patch: { view: "split", nested: { zoom: 1 } },
          event: { type: "opened" },
        });
        expect(first.artifactId).toBe(created.id);
        expect(first.state).toEqual({ view: "split", nested: { zoom: 1 } });
        expect(first.stateVersion).toBe(1);
        expect(first.events).toHaveLength(1);
        expect(first.events[0]).toMatchObject({ payload: { type: "opened" } });
        expect(first.updatedAt).not.toBeNull();

        const second = yield* artifacts.patchArtifactState(created.id, {
          patch: { nested: { pan: { x: 4 } } },
        });
        expect(second.state).toEqual({
          view: "split",
          nested: { zoom: 1, pan: { x: 4 } },
        });
        expect(second.stateVersion).toBe(2);
        expect(second.events).toHaveLength(1);

        for (let index = 0; index < 105; index += 1) {
          yield* artifacts.patchArtifactState(created.id, {
            event: { type: "tick", index },
          });
        }
        const capped = yield* artifacts.getArtifactState(created.id);
        expect(capped.stateVersion).toBe(107);
        expect(capped.events).toHaveLength(100);
        expect(capped.events[99]).toMatchObject({ payload: { type: "tick", index: 104 } });
      }).pipe(Effect.provide(testLayer)),
    );
  });

  it("uses the adr: ref prefix and compiles a working set table of contents", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const artifacts = yield* ArtifactService;
        const refGraph = yield* RefGraphService;
        const { sql } = yield* J3Database;

        const adr = yield* artifacts.createArtifact({
          channelId: "chan_adr",
          kind: "adr",
          title: "Use SQLite",
          content: "# ADR: Use SQLite",
          author: "architect",
        });

        const workingSet = yield* refGraph.listWorkingSet("chan_adr");
        expect(workingSet.map((item) => item.refUri)).toContain(`adr:${adr.slug}`);
        expect(workingSet.some((item) => item.refUri === `art:${adr.slug}`)).toBe(false);

        const now = "2026-01-01T00:00:00.000Z";
        yield* sql`
          INSERT INTO j3_queue_tasks (
            id, channel_id, title, details, status, assignee_agent_id,
            priority, ref_uri, created_at, updated_at
          ) VALUES (
            42, 'chan_adr', 'Ship Phase 3', NULL, 'todo', NULL,
            0, NULL, ${now}, ${now}
          )
        `;
        yield* sql`
          INSERT INTO j3_board_nodes (
            id, board_id, label, kind, parent_group_id, status, ref_uri,
            pinned_x, pinned_y, updated_at
          ) VALUES
            ('node_1', 'board_1', 'Alpha', 'idea', NULL, NULL, NULL, NULL, NULL, ${now}),
            ('node_2', 'board_1', 'Beta', 'idea', NULL, NULL, NULL, NULL, NULL, ${now})
        `;

        const taskItem = yield* refGraph.pinToWorkingSet({
          channelId: "chan_adr",
          refUri: "task:42",
        });
        expect(taskItem.title).toBe("Ship Phase 3");
        expect(taskItem.kind).toBe("task");

        const boardItem = yield* refGraph.pinToWorkingSet({
          channelId: "chan_adr",
          refUri: "board:board_1",
        });
        expect(boardItem.title).toBe("2 nodes");
        expect(boardItem.kind).toBe("board");

        const toc = yield* refGraph.compileWorkingSetToc("chan_adr");
        expect(toc).toContain("| Ref | Title | Kind | Version |");
        expect(toc).toContain(`| adr:${adr.slug} | Use SQLite | adr | v1 |`);
        expect(toc).toContain("| task:42 | Ship Phase 3 | task | - |");
        expect(toc).toContain("| board:board_1 | 2 nodes | board | - |");

        const roomToc = yield* refGraph.buildWorkingSetToc("chan_adr");
        expect(roomToc).toBe(`<working_set>\n${toc}\n</working_set>`);
        expect(yield* refGraph.buildWorkingSetToc("chan_empty")).toBe("");

        const threadChannelId = "thread_room_toc_thread";
        const threadArtifact = yield* artifacts.createArtifact({
          channelId: threadChannelId,
          title: "Thread Working Set",
          content: "# thread",
        });
        expect(yield* refGraph.buildWorkingSetToc(threadChannelId)).toContain(
          `art:${threadArtifact.slug}`,
        );
        expect(j3TurnContext("room_toc_thread")).toContain(`<working_set>\n## Working Set`);
        expect(j3TurnContext("room_toc_thread")).toContain(`art:${threadArtifact.slug}`);

        yield* refGraph.unpinFromWorkingSet("chan_adr", "board:board_1");
        const afterUnpin = yield* refGraph.listWorkingSet("chan_adr");
        expect(afterUnpin.some((item) => item.refUri === "board:board_1")).toBe(false);
      }).pipe(Effect.provide(testLayer)),
    );
  });

  it("refreshes working set context after patching an artifact", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const artifacts = yield* ArtifactService;
        const threadId = "artifact_patch_refresh";
        const created = yield* artifacts.createArtifact({
          channelId: `thread_${threadId}`,
          title: "Refresh Notes",
          content: "# v1",
          author: "architect",
        });

        expect(j3TurnContext(threadId)).toContain(`art:${created.slug}`);
        expect(j3TurnContext(threadId)).toContain("| v1 |");

        yield* artifacts.patchArtifact({
          idOrSlug: created.id,
          expectedVersion: 1,
          content: "# v2",
          author: "architect",
        });

        expect(j3TurnContext(threadId)).toContain(`art:${created.slug}`);
        expect(j3TurnContext(threadId)).toContain("| v2 |");
      }).pipe(Effect.provide(testLayer)),
    );
  });

  it("stores idempotent entity links and queries backlinks and outgoing links", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const refGraph = yield* RefGraphService;

        const first = yield* refGraph.addLink({
          fromUri: "art:architecture",
          toUri: "adr:use-sqlite",
        });
        expect(first.relation).toBe("references");

        yield* refGraph.addLink({
          fromUri: "art:architecture",
          toUri: "adr:use-sqlite",
        });
        yield* refGraph.addLink({
          fromUri: "art:architecture",
          toUri: "adr:use-sqlite",
          relation: "supersedes",
        });
        yield* refGraph.addLink({
          fromUri: "chan:chan_1",
          toUri: "adr:use-sqlite",
          relation: "distilled_into",
        });

        const backlinks = yield* refGraph.getBacklinks("adr:use-sqlite");
        expect(backlinks).toHaveLength(3);
        expect(backlinks).toContainEqual({
          fromUri: "art:architecture",
          toUri: "adr:use-sqlite",
          relation: "references",
        });
        expect(backlinks).toContainEqual({
          fromUri: "art:architecture",
          toUri: "adr:use-sqlite",
          relation: "supersedes",
        });

        const outgoing = yield* refGraph.getOutgoingLinks("art:architecture");
        expect(outgoing).toHaveLength(2);

        yield* refGraph.removeLink("art:architecture", "adr:use-sqlite", "references");
        const afterRemove = yield* refGraph.getOutgoingLinks("art:architecture");
        expect(afterRemove).toEqual([
          {
            fromUri: "art:architecture",
            toUri: "adr:use-sqlite",
            relation: "supersedes",
          },
        ]);

        yield* refGraph.removeLink("art:architecture", "adr:use-sqlite");
        const emptied = yield* refGraph.getOutgoingLinks("art:architecture");
        expect(emptied).toEqual([]);
      }).pipe(Effect.provide(testLayer)),
    );
  });

  it("distills a channel up to upToSeq, collapses messages, and links chan: to art:", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const artifacts = yield* ArtifactService;
        const refGraph = yield* RefGraphService;
        const { sql } = yield* J3Database;
        const channelId = "chan_distill";
        const now = "2026-01-01T00:00:00.000Z";

        const insertMessage = (id: string, seq: number, collapsed: string | null) =>
          sql`
            INSERT INTO j3_messages (
              id, seq, channel_id, sender_kind, sender_id, body, delivery_mode,
              target_agent_ids_json, visible_to_json, broadcasted_at, hop_count,
              collapsed_into_ref, created_at
            ) VALUES (
              ${id}, ${seq}, ${channelId}, 'user', 'user', ${`Message ${seq}`}, 'ambient',
              '[]', NULL, NULL, 0, ${collapsed}, ${now}
            )
          `;

        yield* insertMessage("msg_1", 1, "old:ref");
        yield* insertMessage("msg_2", 2, null);
        yield* insertMessage("msg_3", 3, null);

        const first = yield* artifacts.distillChannel({
          channelId,
          title: "Phase Summary",
          summary: "Everything up to message two.",
          author: "architect",
          upToSeq: 2,
        });

        expect(first.collapsedCount).toBe(1);
        expect(first.refUri).toBe(`art:${first.artifact.slug}`);
        expect(first.artifact.content).toBe("Everything up to message two.");

        const rowsAfterFirst = yield* sql<{
          readonly seq: number;
          readonly collapsed_into_ref: string | null;
        }>`
          SELECT seq, collapsed_into_ref FROM j3_messages
          WHERE channel_id = ${channelId}
          ORDER BY seq ASC
        `;
        expect(rowsAfterFirst.map((row) => row.collapsed_into_ref)).toEqual([
          "old:ref",
          first.refUri,
          null,
        ]);

        const outgoing = yield* refGraph.getOutgoingLinks(`chan:${channelId}`);
        expect(outgoing).toContainEqual({
          fromUri: `chan:${channelId}`,
          toUri: first.refUri,
          relation: "distilled_into",
        });

        const workingSet = yield* refGraph.listWorkingSet(channelId);
        expect(workingSet.some((item) => item.refUri === first.refUri)).toBe(true);

        const second = yield* artifacts.distillChannel({
          channelId,
          title: "Phase Summary 2",
          summary: "Remaining messages.",
        });
        expect(second.collapsedCount).toBe(1);

        const rowsAfterSecond = yield* sql<{
          readonly seq: number;
          readonly collapsed_into_ref: string | null;
        }>`
          SELECT seq, collapsed_into_ref FROM j3_messages
          WHERE channel_id = ${channelId}
          ORDER BY seq ASC
        `;
        expect(rowsAfterSecond.map((row) => row.collapsed_into_ref)).toEqual([
          "old:ref",
          first.refUri,
          second.refUri,
        ]);
      }).pipe(Effect.provide(testLayer)),
    );
  });

  it("creates, retrieves, and exports an html artifact with an .html default path", async () => {
    const tempDirectory = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "j3-html-artifact-test-"),
    );
    const originalHome = process.env.HOME;
    process.env.HOME = tempDirectory;
    try {
      const content = "<!doctype html><h1>Interactive</h1>";
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const artifacts = yield* ArtifactService;
          const created = yield* artifacts.createArtifact({
            channelId: "chan_html",
            kind: "html",
            title: "Interactive Demo",
            content,
            author: "designer",
          });
          expect(created.kind).toBe("html");

          const retrieved = yield* artifacts.getArtifact(created.slug);
          expect(retrieved?.kind).toBe("html");
          expect(retrieved?.content).toBe(content);

          const exported = yield* artifacts.exportArtifactToFile(created.id);
          return { created, exported };
        }).pipe(Effect.provide(testLayer)),
      );

      const expectedPath = NodePath.join(
        tempDirectory,
        ".j3",
        "exports",
        `${result.created.slug}.html`,
      );
      expect(result.exported.writtenPath).toBe(expectedPath);
      expect(result.exported.artifact.syncFilePath).toBe(expectedPath);
      expect(await NodeFSP.readFile(expectedPath, "utf8")).toBe(content);
    } finally {
      if (originalHome === undefined) {
        delete process.env.HOME;
      } else {
        process.env.HOME = originalHome;
      }
      await NodeFSP.rm(tempDirectory, { recursive: true, force: true });
    }
  });

  it("exports an artifact to a file and records the sync file path", async () => {
    const tempDirectory = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "j3-artifact-test-"),
    );
    try {
      const targetPath = NodePath.join(tempDirectory, "nested", "architecture.md");
      await Effect.runPromise(
        Effect.gen(function* () {
          const artifacts = yield* ArtifactService;
          const created = yield* artifacts.createArtifact({
            channelId: "chan_export",
            title: "Export Me",
            content: "# Exported content\n",
            author: "writer",
          });

          const exported = yield* artifacts.exportArtifactToFile(created.id, targetPath);
          expect(exported.writtenPath).toBe(targetPath);
          expect(exported.artifact.syncFilePath).toBe(targetPath);

          const stored = yield* artifacts.getArtifact(created.id);
          expect(stored?.syncFilePath).toBe(targetPath);

          const missingPath = yield* Effect.exit(
            artifacts.exportArtifactToFile("does-not-exist", targetPath),
          );
          expect(missingPath._tag).toBe("Failure");
        }).pipe(Effect.provide(testLayer)),
      );

      const written = await NodeFSP.readFile(targetPath, "utf8");
      expect(written).toBe("# Exported content\n");

      const originalHome = process.env.HOME;
      process.env.HOME = tempDirectory;
      try {
        const fallback = await Effect.runPromise(
          Effect.gen(function* () {
            const artifacts = yield* ArtifactService;
            const artifact = yield* artifacts.createArtifact({
              channelId: "chan_export",
              title: "No Path",
              content: "content",
            });
            const result = yield* artifacts.exportArtifactToFile(artifact.id);
            return { artifact: artifact.slug, result };
          }).pipe(Effect.provide(testLayer)),
        );
        const expectedPath = NodePath.join(
          tempDirectory,
          ".j3",
          "exports",
          `${fallback.artifact}.md`,
        );
        expect(fallback.result.writtenPath).toBe(expectedPath);
        expect(fallback.result.artifact.syncFilePath).toBe(expectedPath);
        expect(await NodeFSP.readFile(expectedPath, "utf8")).toBe("content");
      } finally {
        if (originalHome === undefined) {
          delete process.env.HOME;
        } else {
          process.env.HOME = originalHome;
        }
      }
    } finally {
      await NodeFSP.rm(tempDirectory, { recursive: true, force: true });
    }
  });
});
