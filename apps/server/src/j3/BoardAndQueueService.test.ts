// oxlint-disable t3code/no-manual-effect-runtime-in-tests effecttsgo/global-date-in-effect -- Existing promise-based test helper and deterministic test clocks.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { describe, expect, it } from "vite-plus/test";

import { InboxActivityService, layer as inboxLayer } from "./InboxActivityService.ts";
import { J3Database, layerMemory } from "./persistence/J3Database.ts";
import { QueueService, layer as queueLayer } from "./QueueService.ts";
import { SemanticBoardService, layer as semanticBoardLayer } from "./SemanticBoardService.ts";
import { UsageResetQueueService, layer as usageResetQueueLayer } from "./UsageResetQueueService.ts";

const baseLayer = inboxLayer.pipe(Layer.provideMerge(layerMemory));
const testLayer = Layer.mergeAll(semanticBoardLayer, queueLayer).pipe(
  Layer.provideMerge(baseLayer),
);

const runWithLayer = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    SemanticBoardService | QueueService | InboxActivityService | J3Database
  >,
) => Effect.runPromise(effect.pipe(Effect.provide(testLayer)));

const usageResetQueueTestLayer = usageResetQueueLayer.pipe(Layer.provideMerge(layerMemory));
const runWithUsageResetQueue = <A, E>(
  effect: Effect.Effect<A, E, UsageResetQueueService | J3Database>,
) => Effect.runPromise(effect.pipe(Effect.provide(usageResetQueueTestLayer)));

describe("SemanticBoardService", () => {
  it("supports node and edge CRUD and lists distinct boards alphabetically", async () => {
    await runWithLayer(
      Effect.gen(function* () {
        const boards = yield* SemanticBoardService;

        const idea = yield* boards.addNode({ boardId: "roadmap", label: "Idea A" });
        expect(idea.id.startsWith("node_")).toBe(true);
        expect(idea.kind).toBe("idea");
        expect(idea.pinnedX).toBeNull();
        expect(idea.pinnedY).toBeNull();

        const component = yield* boards.addNode({
          boardId: "roadmap",
          label: "Auth service",
          kind: "component",
          refUri: "j3://artifact/auth",
          status: "draft",
        });
        expect(component.kind).toBe("component");
        expect(component.refUri).toBe("j3://artifact/auth");
        expect(component.status).toBe("draft");

        yield* boards.addNode({ boardId: "architecture", label: "Root" });
        const boardIds = yield* boards.listBoards();
        expect(boardIds).toEqual(["architecture", "roadmap"]);

        const updated = yield* boards.updateNode({
          id: idea.id,
          label: "Idea A (renamed)",
          kind: "decision",
          status: "accepted",
          parentGroupId: component.id,
        });
        expect(updated.label).toBe("Idea A (renamed)");
        expect(updated.kind).toBe("decision");
        expect(updated.status).toBe("accepted");
        expect(updated.parentGroupId).toBe(component.id);

        const edge = yield* boards.connect({
          boardId: "roadmap",
          fromNodeId: idea.id,
          toNodeId: component.id,
          label: "depends on",
        });
        expect(edge.id.startsWith("edge_")).toBe(true);
        expect(edge.label).toBe("depends on");

        const withEdge = yield* boards.compileLayout("roadmap");
        expect(withEdge.edges).toHaveLength(1);
        expect(withEdge.edges[0]?.id).toBe(edge.id);

        yield* boards.disconnect(edge.id);
        const withoutEdge = yield* boards.compileLayout("roadmap");
        expect(withoutEdge.edges).toHaveLength(0);

        const missing = yield* Effect.flip(boards.updateNode({ id: "node_missing", label: "x" }));
        expect(missing._tag).toBe("J3OperationError");

        const badEdge = yield* Effect.flip(
          boards.connect({
            boardId: "roadmap",
            fromNodeId: idea.id,
            toNodeId: "node_missing",
          }),
        );
        expect(badEdge._tag).toBe("J3OperationError");
      }),
    );
  });

  it("updates edge labels and rejects missing edges", async () => {
    await runWithLayer(
      Effect.gen(function* () {
        const boards = yield* SemanticBoardService;

        const a = yield* boards.addNode({ boardId: "edge-labels", label: "A" });
        const b = yield* boards.addNode({ boardId: "edge-labels", label: "B" });
        const edge = yield* boards.connect({
          boardId: "edge-labels",
          fromNodeId: a.id,
          toNodeId: b.id,
          label: "depends on",
        });

        const renamed = yield* boards.updateEdge({ id: edge.id, label: "informs" });
        expect(renamed.id).toBe(edge.id);
        expect(renamed.label).toBe("informs");
        const renamedLayout = yield* boards.compileLayout("edge-labels");
        expect(renamedLayout.edges.find((entry) => entry.id === edge.id)?.label).toBe("informs");

        const cleared = yield* boards.updateEdge({ id: edge.id, label: null });
        expect(cleared.label).toBeNull();
        const clearedLayout = yield* boards.compileLayout("edge-labels");
        expect(clearedLayout.edges.find((entry) => entry.id === edge.id)?.label).toBeNull();

        const missing = yield* Effect.flip(boards.updateEdge({ id: "edge_missing", label: "x" }));
        expect(missing._tag).toBe("J3OperationError");
      }),
    );
  });

  it("removes incident edges when a node is removed", async () => {
    await runWithLayer(
      Effect.gen(function* () {
        const boards = yield* SemanticBoardService;

        const a = yield* boards.addNode({ boardId: "b1", label: "A" });
        const b = yield* boards.addNode({ boardId: "b1", label: "B" });
        const c = yield* boards.addNode({ boardId: "b1", label: "C" });

        const ab = yield* boards.connect({ boardId: "b1", fromNodeId: a.id, toNodeId: b.id });
        const bc = yield* boards.connect({ boardId: "b1", fromNodeId: b.id, toNodeId: c.id });
        const ac = yield* boards.connect({ boardId: "b1", fromNodeId: a.id, toNodeId: c.id });

        yield* boards.removeNode(b.id);

        const layout = yield* boards.compileLayout("b1");
        expect(layout.nodes.map((entry) => entry.node.id).sort()).toEqual([a.id, c.id].sort());
        expect(layout.edges.map((edge) => edge.id)).toEqual([ac.id]);
        expect(layout.edges.some((edge) => edge.id === ab.id || edge.id === bc.id)).toBe(false);
      }),
    );
  });

  it("compiles a deterministic non-overlapping layered layout and preserves pinned coordinates verbatim", async () => {
    await runWithLayer(
      Effect.gen(function* () {
        const boards = yield* SemanticBoardService;

        const a = yield* boards.addNode({ boardId: "layout", label: "A" });
        const b = yield* boards.addNode({ boardId: "layout", label: "B" });
        const c = yield* boards.addNode({ boardId: "layout", label: "C" });
        const d = yield* boards.addNode({ boardId: "layout", label: "D" });

        yield* boards.connect({ boardId: "layout", fromNodeId: a.id, toNodeId: b.id });
        yield* boards.connect({ boardId: "layout", fromNodeId: b.id, toNodeId: d.id });
        yield* boards.connect({ boardId: "layout", fromNodeId: a.id, toNodeId: c.id });

        const pinned = yield* boards.pinNodePosition({ id: d.id, x: 777.5, y: -42 });
        expect(pinned.pinnedX).toBe(777.5);
        expect(pinned.pinnedY).toBe(-42);

        const first = yield* boards.compileLayout("layout");
        const second = yield* boards.compileLayout("layout");

        expect(first.nodes.map((n) => [n.node.id, n.x, n.y])).toEqual(
          second.nodes.map((n) => [n.node.id, n.x, n.y]),
        );

        const pinnedLayout = first.nodes.find((n) => n.node.id === d.id);
        expect(pinnedLayout?.isPinned).toBe(true);
        expect(pinnedLayout?.x).toBe(777.5);
        expect(pinnedLayout?.y).toBe(-42);

        for (const entry of first.nodes) {
          expect(entry.width).toBe(208);
          expect(entry.height).toBe(56);
          if (entry.node.id !== d.id) {
            expect(entry.isPinned).toBe(false);
          }
        }
        expect(first.nodes.find((n) => n.node.id === a.id)?.y).toBeLessThan(
          first.nodes.find((n) => n.node.id === b.id)?.y ?? Number.NaN,
        );
        expect(first.nodes.find((n) => n.node.id === a.id)?.y).toBeLessThan(
          first.nodes.find((n) => n.node.id === c.id)?.y ?? Number.NaN,
        );

        for (let i = 0; i < first.nodes.length; i += 1) {
          for (let j = i + 1; j < first.nodes.length; j += 1) {
            const left = first.nodes[i];
            const right = first.nodes[j];
            if (!left || !right) continue;
            const overlap =
              left.x < right.x + right.width &&
              right.x < left.x + left.width &&
              left.y < right.y + right.height &&
              right.y < left.y + left.height;
            expect(overlap).toBe(false);
          }
        }
      }),
    );
  });

  it("frames unpinned group nodes around their members and keeps pinned groups in place", async () => {
    await runWithLayer(
      Effect.gen(function* () {
        const boards = yield* SemanticBoardService;

        const group = yield* boards.addNode({
          boardId: "group-frame",
          label: "Group",
          kind: "group",
        });
        const first = yield* boards.addNode({
          boardId: "group-frame",
          label: "First",
          parentGroupId: group.id,
        });
        const second = yield* boards.addNode({
          boardId: "group-frame",
          label: "Second",
          parentGroupId: group.id,
        });

        const layout = yield* boards.compileLayout("group-frame");
        const groupLayout = layout.nodes.find((entry) => entry.node.id === group.id);
        const memberLayouts = layout.nodes.filter(
          (entry) => entry.node.id === first.id || entry.node.id === second.id,
        );
        expect(groupLayout).toBeDefined();
        expect(memberLayouts).toHaveLength(2);
        if (!groupLayout) return;

        const minX = Math.min(...memberLayouts.map((entry) => entry.x));
        const minY = Math.min(...memberLayouts.map((entry) => entry.y));
        const maxX = Math.max(...memberLayouts.map((entry) => entry.x + entry.width));
        const maxY = Math.max(...memberLayouts.map((entry) => entry.y + entry.height));
        expect(groupLayout.x).toBe(minX - 24);
        expect(groupLayout.y).toBe(minY - 40);
        expect(groupLayout.width).toBe(maxX - minX + 48);
        expect(groupLayout.height).toBe(maxY - minY + 64);
        expect(groupLayout.isPinned).toBe(false);
        for (const member of memberLayouts) {
          expect(member.x).toBeGreaterThanOrEqual(groupLayout.x + 24);
          expect(member.y).toBeGreaterThanOrEqual(groupLayout.y + 40);
          expect(member.x + member.width).toBeLessThanOrEqual(
            groupLayout.x + groupLayout.width - 24,
          );
          expect(member.y + member.height).toBeLessThanOrEqual(
            groupLayout.y + groupLayout.height - 24,
          );
        }

        yield* boards.pinNodePosition({ id: group.id, x: 500, y: 600 });
        const pinned = yield* boards.compileLayout("group-frame");
        const pinnedGroup = pinned.nodes.find((entry) => entry.node.id === group.id);
        expect(pinnedGroup?.isPinned).toBe(true);
        expect(pinnedGroup?.x).toBe(500);
        expect(pinnedGroup?.y).toBe(600);
        expect(pinnedGroup?.width).toBe(208);
        expect(pinnedGroup?.height).toBe(56);
      }),
    );
  });

  it("handles cycles safely and emits parseable Excalidraw v2 JSON with rectangles, bound text, and arrows", async () => {
    await runWithLayer(
      Effect.gen(function* () {
        const boards = yield* SemanticBoardService;

        const a = yield* boards.addNode({ boardId: "cyclic", label: "A" });
        const b = yield* boards.addNode({ boardId: "cyclic", label: "B" });
        const c = yield* boards.addNode({ boardId: "cyclic", label: "C" });

        const ab = yield* boards.connect({ boardId: "cyclic", fromNodeId: a.id, toNodeId: b.id });
        yield* boards.connect({ boardId: "cyclic", fromNodeId: b.id, toNodeId: c.id });
        yield* boards.connect({ boardId: "cyclic", fromNodeId: c.id, toNodeId: a.id });

        const layout = yield* boards.compileLayout("cyclic");
        expect(layout.nodes).toHaveLength(3);
        for (const entry of layout.nodes) {
          expect(Number.isFinite(entry.x)).toBe(true);
          expect(Number.isFinite(entry.y)).toBe(true);
        }

        for (let i = 0; i < layout.nodes.length; i += 1) {
          for (let j = i + 1; j < layout.nodes.length; j += 1) {
            const left = layout.nodes[i];
            const right = layout.nodes[j];
            if (!left || !right) continue;
            const overlap =
              left.x < right.x + right.width &&
              right.x < left.x + left.width &&
              left.y < right.y + right.height &&
              right.y < left.y + left.height;
            expect(overlap).toBe(false);
          }
        }

        const parsed = JSON.parse(layout.excalidrawJson) as {
          type: string;
          version: number;
          source: string;
          appState: { viewBackgroundColor: string };
          files: Record<string, unknown>;
          elements: Array<{
            id: string;
            type: string;
            containerId?: string;
            boundElements?: Array<{ id: string; type: string }> | null;
            startBinding?: { elementId: string } | null;
            endBinding?: { elementId: string } | null;
          }>;
        };

        expect(parsed.type).toBe("excalidraw");
        expect(parsed.version).toBe(2);
        expect(parsed.source).toBe("j3-code");
        expect(parsed.appState.viewBackgroundColor).toBe("#0f1117");
        expect(parsed.files).toEqual({});

        const rectangles = parsed.elements.filter((element) => element.type === "rectangle");
        const texts = parsed.elements.filter((element) => element.type === "text");
        const arrows = parsed.elements.filter((element) => element.type === "arrow");

        expect(rectangles).toHaveLength(3);
        expect(texts).toHaveLength(3);
        expect(arrows).toHaveLength(3);

        for (const node of [a, b, c]) {
          const rectangle = rectangles.find((element) => element.id === node.id);
          const text = texts.find((element) => element.containerId === node.id);
          expect(rectangle).toBeDefined();
          expect(text).toBeDefined();
          expect(rectangle?.boundElements?.some((entry) => entry.id === text?.id)).toBe(true);
        }

        const arrow = arrows.find((element) => element.id === ab.id);
        expect(arrow?.startBinding?.elementId).toBe(a.id);
        expect(arrow?.endBinding?.elementId).toBe(b.id);
      }),
    );
  });
});

describe("QueueService", () => {
  it("adds tasks, orders by priority then id, filters, updates to done, and removes", async () => {
    await runWithLayer(
      Effect.gen(function* () {
        const queue = yield* QueueService;
        const inbox = yield* InboxActivityService;

        const low = yield* queue.addTask({ channelId: "c1", title: "Low", priority: 1 });
        const high = yield* queue.addTask({ channelId: "c1", title: "High", priority: 10 });
        const midA = yield* queue.addTask({ channelId: "c1", title: "Mid A", priority: 5 });
        const midB = yield* queue.addTask({ channelId: "c1", title: "Mid B", priority: 5 });
        const other = yield* queue.addTask({ channelId: "c2", title: "Other", priority: 100 });

        expect(low.status).toBe("todo");
        expect(low.priority).toBe(1);
        expect(high.assigneeAgentId).toBeNull();

        const defaultPriority = yield* queue.addTask({ channelId: "c3", title: "Default" });
        expect(defaultPriority.priority).toBe(0);

        const c1Tasks = yield* queue.listTasks("c1");
        expect(c1Tasks.map((task) => task.id)).toEqual([high.id, midA.id, midB.id, low.id]);

        const allTasks = yield* queue.listTasks();
        expect(allTasks[0]?.id).toBe(other.id);
        expect(allTasks.some((task) => task.id === defaultPriority.id)).toBe(true);

        const fetched = yield* queue.getTask(midA.id);
        expect(fetched?.title).toBe("Mid A");
        expect(yield* queue.getTask(999_999)).toBeNull();

        const done = yield* queue.updateTask({
          id: high.id,
          status: "done",
          details: "Finished",
        });
        expect(done.status).toBe("done");
        expect(done.details).toBe("Finished");

        const doneTasks = yield* queue.listTasks("c1", "done");
        expect(doneTasks.map((task) => task.id)).toEqual([high.id]);

        const activity = yield* inbox.listActivity();
        expect(activity.some((event) => event.eventType === "queue_task_done")).toBe(true);

        yield* queue.removeTask(low.id);
        expect(yield* queue.getTask(low.id)).toBeNull();
      }),
    );
  });

  it("prevents conflicting claims and rejects claiming done or missing tasks", async () => {
    await runWithLayer(
      Effect.gen(function* () {
        const queue = yield* QueueService;

        const task = yield* queue.addTask({
          channelId: "c1",
          title: "Investigate bug",
          priority: 3,
        });
        expect(task.status).toBe("todo");

        const claimed = yield* queue.claimTask(task.id, "agent_a");
        expect(claimed.status).toBe("claimed");
        expect(claimed.assigneeAgentId).toBe("agent_a");

        const conflict = yield* Effect.flip(queue.claimTask(task.id, "agent_b"));
        expect(conflict._tag).toBe("J3OperationError");

        // Same agent can re-claim idempotently.
        const reclaimed = yield* queue.claimTask(task.id, "agent_a");
        expect(reclaimed.status).toBe("claimed");
        expect(reclaimed.assigneeAgentId).toBe("agent_a");

        const persisted = yield* queue.getTask(task.id);
        expect(persisted?.assigneeAgentId).toBe("agent_a");

        const blocked = yield* queue.updateTask({ id: task.id, status: "done" });
        expect(blocked.status).toBe("done");

        const claimDone = yield* Effect.flip(queue.claimTask(task.id, "agent_c"));
        expect(claimDone._tag).toBe("J3OperationError");

        const missing = yield* Effect.flip(queue.claimTask(424_242, "agent_a"));
        expect(missing._tag).toBe("J3OperationError");

        const updateMissing = yield* Effect.flip(queue.updateTask({ id: 424_242, title: "Nope" }));
        expect(updateMissing._tag).toBe("J3OperationError");
      }),
    );
  });
});

describe("UsageResetQueueService", () => {
  it("dispatches due queued messages and marks them sent", async () => {
    await runWithUsageResetQueue(
      Effect.gen(function* () {
        const queue = yield* UsageResetQueueService;
        const baseNow = new Date("2026-12-26T10:00:00.000Z");
        const item = yield* queue.enqueue(
          {
            channelId: "chan_due",
            providerInstanceId: "claude-default",
            payloadJson: JSON.stringify({ text: "Continue refactor" }),
            workspaceCwd: "/tmp/j3-due",
            resetAt: "2026-12-26T10:10:00.000Z",
          },
          { now: baseNow, resolveGitHead: async () => "aaaa1111" },
        );

        const dispatched: Array<string> = [];
        const result = yield* queue.drainDueMessages(
          (queued) =>
            Effect.sync(() => {
              dispatched.push(queued.id);
            }),
          {
            now: new Date("2026-12-26T10:12:00.000Z"),
            readGitHeadSha: () => Effect.succeed("aaaa1111"),
          },
        );

        expect(result).toEqual({ sent: 1, pausedDrift: 0, failed: 0 });
        expect(dispatched).toEqual([item.id]);

        const sent = yield* queue.list({ channelId: "chan_due", status: "sent" });
        expect(sent.map((entry) => entry.id)).toEqual([item.id]);
        expect(sent[0]?.lastError).toBeNull();
      }),
    );
  });

  it("pauses drifted messages without dispatching them", async () => {
    await runWithUsageResetQueue(
      Effect.gen(function* () {
        const queue = yield* UsageResetQueueService;
        const baseNow = new Date("2026-12-26T10:00:00.000Z");
        const item = yield* queue.enqueue(
          {
            channelId: "chan_drift",
            providerInstanceId: "claude-default",
            payloadJson: JSON.stringify({ text: "Continue refactor" }),
            workspaceCwd: "/tmp/j3-drift",
            resetAt: "2026-12-26T10:10:00.000Z",
          },
          { now: baseNow, resolveGitHead: async () => "aaaa1111" },
        );

        let dispatched = false;
        const result = yield* queue.drainDueMessages(
          () =>
            Effect.sync(() => {
              dispatched = true;
            }),
          {
            now: new Date("2026-12-26T10:12:00.000Z"),
            readGitHeadSha: () => Effect.succeed("bbbb2222"),
          },
        );

        expect(result).toEqual({ sent: 0, pausedDrift: 1, failed: 0 });
        expect(dispatched).toBe(false);

        const paused = yield* queue.list({ channelId: "chan_drift", status: "paused_drift" });
        expect(paused.map((entry) => entry.id)).toEqual([item.id]);
        expect(paused[0]?.lastError).toContain("aaaa111");
        expect(paused[0]?.lastError).toContain("bbbb222");
      }),
    );
  });

  it("records retry count and last error when dispatch fails", async () => {
    await runWithUsageResetQueue(
      Effect.gen(function* () {
        const queue = yield* UsageResetQueueService;
        const baseNow = new Date("2026-12-26T10:00:00.000Z");
        const item = yield* queue.enqueue(
          {
            channelId: "chan_fail",
            providerInstanceId: "claude-default",
            payloadJson: JSON.stringify({ text: "Continue refactor" }),
            resetAt: "2026-12-26T10:10:00.000Z",
          },
          { now: baseNow },
        );

        const result = yield* queue.drainDueMessages(() => Effect.fail("dispatch boom"), {
          now: new Date("2026-12-26T10:12:00.000Z"),
        });

        expect(result).toEqual({ sent: 0, pausedDrift: 0, failed: 1 });

        const waiting = yield* queue.list({ channelId: "chan_fail", status: "waiting" });
        expect(waiting.map((entry) => entry.id)).toEqual([item.id]);
        expect(waiting[0]?.retryCount).toBe(1);
        expect(waiting[0]?.lastError).toContain("dispatch boom");
      }),
    );
  });
});
