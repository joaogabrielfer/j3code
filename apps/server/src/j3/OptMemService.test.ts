import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { OptMemService, computePendingNapSpans, layer as optMemLayer } from "./OptMemService.ts";
import { J3Database, layerMemory } from "./persistence/J3Database.ts";

const testLayer = optMemLayer.pipe(Layer.provideMerge(layerMemory));

describe("OptMemService", () => {
  it.effect("memoNote assigns monotonic 0-based indices and enforces the 280-char limit", () =>
    Effect.gen(function* () {
      const optmem = yield* OptMemService;
      const treeId = "tree_notes";

      const first = yield* optmem.memoNote({ treeId, author: "alice", content: "first note" });
      const second = yield* optmem.memoNote({ treeId, author: "bob", content: "second note" });
      expect(first.idx).toBe(0);
      expect(second.idx).toBe(1);

      const maxContent = "x".repeat(280);
      const third = yield* optmem.memoNote({ treeId, author: "alice", content: maxContent });
      expect(third.idx).toBe(2);
      expect(third.content).toHaveLength(280);

      const overLimit = yield* Effect.flip(
        optmem.memoNote({ treeId, author: "alice", content: "x".repeat(281) }),
      );
      expect(overLimit._tag).toBe("J3OperationError");

      const fourth = yield* optmem.memoNote({ treeId, author: "bob", content: "fourth note" });
      expect(fourth.idx).toBe(3);

      const log = yield* optmem.exportLog(treeId);
      expect(log.split("\n")).toEqual([
        `[0] (${first.createdAt}) alice: first note`,
        `[1] (${second.createdAt}) bob: second note`,
        `[2] (${third.createdAt}) alice: ${maxContent}`,
        `[3] (${fourth.createdAt}) bob: fourth note`,
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("memoNote allocates unique contiguous indices under concurrent writes", () =>
    Effect.gen(function* () {
      const optmem = yield* OptMemService;
      const { sql } = yield* J3Database;
      const treeId = "tree_concurrent";
      const count = 20;

      const entries = yield* Effect.all(
        Array.from({ length: count }, (_, index) =>
          optmem.memoNote({
            treeId,
            author: `author-${index}`,
            content: `concurrent-note-${index}`,
          }),
        ),
        { concurrency: "unbounded" },
      );

      const expectedIndices = Array.from({ length: count }, (_, index) => index);
      expect(entries.map((entry) => entry.idx).sort((a, b) => a - b)).toEqual(expectedIndices);
      expect(new Set(entries.map((entry) => entry.id)).size).toBe(count);

      const entryRows = yield* sql<{ readonly idx: number }>`
        SELECT idx FROM j3_optmem_entries
        WHERE tree_id = ${treeId}
        ORDER BY idx ASC
      `;
      expect(entryRows.map((row) => row.idx)).toEqual(expectedIndices);

      const ftsRows = yield* sql<{ readonly idx: number }>`
        SELECT idx FROM j3_optmem_fts
        WHERE tree_id = ${treeId}
        ORDER BY idx ASC
      `;
      expect(ftsRows.map((row) => row.idx)).toEqual(expectedIndices);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("memoNap builds the power-of-2 summary tree bottom-up", () =>
    Effect.gen(function* () {
      const optmem = yield* OptMemService;
      const treeId = "tree_nap";
      for (let i = 0; i < 8; i++) {
        yield* optmem.memoNote({ treeId, author: "alice", content: `note-${i}` });
      }

      expect(computePendingNapSpans(8, [])).toEqual([
        { lo: 0, hi: 1 },
        { lo: 2, hi: 3 },
        { lo: 4, hi: 5 },
        { lo: 6, hi: 7 },
        { lo: 0, hi: 3 },
        { lo: 4, hi: 7 },
        { lo: 0, hi: 7 },
      ]);

      const nodes = yield* optmem.memoNap({ treeId });
      expect(nodes.map((node) => ({ lo: node.lo, hi: node.hi }))).toEqual([
        { lo: 0, hi: 7 },
        { lo: 0, hi: 3 },
        { lo: 4, hi: 7 },
        { lo: 0, hi: 1 },
        { lo: 2, hi: 3 },
        { lo: 4, hi: 5 },
        { lo: 6, hi: 7 },
      ]);
      expect(nodes.every((node) => !node.stale)).toBe(true);
      expect(nodes.every((node) => node.summary.length > 0 && node.summary.length <= 280)).toBe(
        true,
      );
      expect(nodes.find((node) => node.lo === 0 && node.hi === 7)?.summary).toContain("note-0");
      expect(computePendingNapSpans(8, nodes)).toEqual([]);

      yield* optmem.memoNote({ treeId, author: "alice", content: "note-8" });
      yield* optmem.memoNote({ treeId, author: "alice", content: "note-9" });
      expect(computePendingNapSpans(10, nodes)).toEqual([{ lo: 8, hi: 9 }]);

      const refreshed = yield* optmem.memoNap({ treeId });
      expect(computePendingNapSpans(10, refreshed)).toEqual([]);
      expect(refreshed.some((node) => node.lo === 8 && node.hi === 9)).toBe(true);

      const manual = yield* optmem.memoNap({ treeId, lo: 8, hi: 9, summary: "manual pair" });
      expect(manual.find((node) => node.lo === 8 && node.hi === 9)?.summary).toBe("manual pair");

      const invalid = yield* Effect.flip(optmem.memoNap({ treeId, lo: 3, hi: 2, summary: "bad" }));
      expect(invalid._tag).toBe("J3OperationError");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("memoWake selects logarithmic summaries and recent verbatim entries", () =>
    Effect.gen(function* () {
      const optmem = yield* OptMemService;
      const treeId = "tree_wake";
      for (let i = 0; i < 16; i++) {
        yield* optmem.memoNote({
          treeId,
          author: "alice",
          content: `entry-${String(i).padStart(2, "0")}`,
        });
      }
      yield* optmem.memoNap({ treeId });

      const wake = yield* optmem.memoWake(treeId);
      expect(wake.totalEntries).toBe(16);
      expect(wake.summaries.map((node) => ({ lo: node.lo, hi: node.hi }))).toEqual([
        { lo: 0, hi: 7 },
        { lo: 8, hi: 11 },
      ]);
      expect(wake.recentEntries.map((entry) => entry.idx)).toEqual([12, 13, 14, 15]);
      expect(wake.pendingNapSpans).toEqual([]);
      expect(wake.formattedContext).toContain("[0..7]");
      expect(wake.formattedContext).toContain("entry-00");
      expect(wake.formattedContext).toContain("entry-12");
      expect(wake.formattedContext).toContain("entry-15");

      const allCovered = yield* optmem.memoWake(treeId, 0);
      expect(allCovered.recentEntries).toEqual([]);
      expect(allCovered.summaries.map((node) => ({ lo: node.lo, hi: node.hi }))).toEqual([
        { lo: 0, hi: 15 },
      ]);

      const partialTree = "tree_wake_uncovered";
      yield* optmem.memoNote({ treeId: partialTree, author: "bob", content: "alpha" });
      yield* optmem.memoNote({ treeId: partialTree, author: "bob", content: "beta" });
      yield* optmem.memoNote({ treeId: partialTree, author: "bob", content: "gamma" });

      const partialWake = yield* optmem.memoWake(partialTree, 1);
      expect(partialWake.summaries).toEqual([]);
      expect(partialWake.recentEntries.map((entry) => entry.idx)).toEqual([2]);
      expect(partialWake.pendingNapSpans).toEqual([{ lo: 0, hi: 1 }]);
      expect(partialWake.formattedContext).toContain("alpha");
      expect(partialWake.formattedContext).toContain("beta");
      expect(partialWake.formattedContext).toContain("gamma");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("memoRecall supports FTS5 punctuation queries, LIKE fallback, and regex", () =>
    Effect.gen(function* () {
      const optmem = yield* OptMemService;
      const treeId = "tree_recall";
      yield* optmem.memoNote({
        treeId,
        author: "alice",
        content: "Fixed the JWT auth bug: token? yes!",
      });
      yield* optmem.memoNote({
        treeId,
        author: "bob",
        content: "Deployed billing service (v2.3)",
      });
      yield* optmem.memoNote({ treeId, author: "carol", content: "Investigate C++ memory leak" });
      yield* optmem.memoNote({ treeId, author: "dave", content: "symbols ??? here" });

      const authMatches = yield* optmem.memoRecall({ treeId, query: "auth: token?" });
      expect(authMatches.map((entry) => entry.author)).toEqual(["alice"]);

      const punctuationOnly = yield* optmem.memoRecall({ treeId, query: "???" });
      expect(punctuationOnly.map((entry) => entry.author)).toEqual(["dave"]);

      const cpp = yield* optmem.memoRecall({ treeId, query: "C++" });
      expect(cpp.map((entry) => entry.author)).toEqual(["carol"]);

      const regexMatches = yield* optmem.memoRecall({
        treeId,
        query: "jwt|billing",
        mode: "regex",
      });
      expect(regexMatches.map((entry) => entry.author)).toEqual(["alice", "bob"]);

      const limited = yield* optmem.memoRecall({
        treeId,
        query: ".*",
        mode: "regex",
        limit: 1,
      });
      expect(limited).toHaveLength(1);
      expect(limited[0]?.idx).toBe(0);

      const clamped = yield* optmem.memoRecall({
        treeId,
        query: ".*",
        mode: "regex",
        limit: 0,
      });
      expect(clamped).toHaveLength(1);

      const invalid = yield* Effect.flip(optmem.memoRecall({ treeId, query: "(", mode: "regex" }));
      expect(invalid._tag).toBe("J3OperationError");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("memoZoom and memoForget delete entries, FTS rows, and affected summaries", () =>
    Effect.gen(function* () {
      const optmem = yield* OptMemService;
      const { sql } = yield* J3Database;
      const treeId = "tree_zoom";
      for (let i = 0; i < 8; i++) {
        yield* optmem.memoNote({ treeId, author: "alice", content: `zoom-note-${i}` });
      }
      yield* optmem.memoNap({ treeId });

      const zoom = yield* optmem.memoZoom({ treeId, lo: 2, hi: 5 });
      expect(zoom.entries.map((entry) => entry.idx)).toEqual([2, 3, 4, 5]);
      expect(zoom.nodes.length).toBeGreaterThan(0);
      expect(zoom.nodes.every((node) => node.lo <= 5 && node.hi >= 2)).toBe(true);
      expect(zoom.nodes.some((node) => node.lo === 0 && node.hi === 1)).toBe(false);
      expect(zoom.nodes.some((node) => node.lo === 6 && node.hi === 7)).toBe(false);

      const forgotten = yield* optmem.memoForget({ treeId, lo: 0, hi: 3 });
      expect(forgotten).toBe(4);

      const zoomAfterForget = yield* optmem.memoZoom({ treeId, lo: 0, hi: 7 });
      expect(zoomAfterForget.entries.map((entry) => entry.idx)).toEqual([4, 5, 6, 7]);
      expect(zoomAfterForget.entries.every((entry) => !entry.content.includes("zoom-note-0"))).toBe(
        true,
      );
      expect(zoomAfterForget.nodes.every((node) => node.lo >= 4)).toBe(true);

      const ftsRows = yield* sql<{ readonly idx: number }>`
        SELECT idx FROM j3_optmem_fts
        WHERE tree_id = ${treeId}
        ORDER BY idx ASC
      `;
      expect(ftsRows.map((row) => row.idx)).toEqual([4, 5, 6, 7]);

      const forgottenRecall = yield* optmem.memoRecall({ treeId, query: "zoom-note-0" });
      expect(forgottenRecall).toEqual([]);
      const remainingRecall = yield* optmem.memoRecall({ treeId, query: "zoom-note-4" });
      expect(remainingRecall.map((entry) => entry.idx)).toEqual([4]);

      const wakeAfterForget = yield* optmem.memoWake(treeId);
      expect(wakeAfterForget.totalEntries).toBe(4);
      expect(wakeAfterForget.formattedContext).not.toContain("zoom-note-0");
      expect(wakeAfterForget.formattedContext).toContain("zoom-note-4");

      const renapped = yield* optmem.memoNap({ treeId });
      expect(renapped.every((node) => !node.summary.includes("zoom-note-0"))).toBe(true);
      expect(renapped.every((node) => !node.summary.includes("zoom-note-1"))).toBe(true);
      expect(renapped.every((node) => !node.summary.includes("zoom-note-2"))).toBe(true);
      expect(renapped.every((node) => !node.summary.includes("zoom-note-3"))).toBe(true);

      const wakeAfterRenap = yield* optmem.memoWake(treeId);
      expect(wakeAfterRenap.formattedContext).not.toContain("zoom-note-0");
      expect(wakeAfterRenap.formattedContext).not.toContain("zoom-note-3");

      const log = yield* optmem.exportLog(treeId);
      expect(log.split("\n")).toHaveLength(4);
      expect(computePendingNapSpans(4, renapped)).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
  );
});
