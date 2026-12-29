// oxlint-disable effecttsgo/node-builtin-import -- GPU lease test writes marker files and runs real child processes.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import type { J3GraphEdge, J3GraphNode } from "@t3tools/contracts";

import { GraphService, layer as graphLayer } from "./GraphService.ts";
import { InboxActivityService, layer as inboxLayer } from "./InboxActivityService.ts";
import { layerMemory } from "./persistence/J3Database.ts";

const baseLayer = inboxLayer.pipe(Layer.provideMerge(layerMemory));
const testLayer = graphLayer.pipe(Layer.provideMerge(baseLayer));

const triggerNode = (id = "trigger"): J3GraphNode => ({
  id,
  kind: "trigger",
  label: "Trigger",
  config: { triggerKind: "manual" },
});

const edge = (id: string, from: string, to: string, branch?: string): J3GraphEdge => ({
  id,
  from,
  to,
  ...(branch !== undefined ? { branch } : {}),
});

const nodeJsonScript = (value: unknown): ReadonlyArray<string> => [
  "node",
  "-e",
  `process.stdout.write(JSON.stringify(${JSON.stringify(value)}))`,
];

const waitForLog = (dirPath: string, logPath: string, marker: string) =>
  Effect.callback<void>((resume) => {
    let watcher: NodeFS.FSWatcher | undefined;
    let settled = false;
    const close = () => {
      if (watcher !== undefined) {
        watcher.close();
        watcher = undefined;
      }
    };
    const check = () => {
      if (settled) return;
      if (NodeFS.existsSync(logPath) && NodeFS.readFileSync(logPath, "utf8").includes(marker)) {
        settled = true;
        close();
        resume(Effect.void);
      }
    };
    watcher = NodeFS.watch(dirPath, () => check());
    check();
    return Effect.sync(close);
  });

describe("GraphService", () => {
  it.effect("creates, lists, filters, updates, and deletes graphs and routines", () =>
    Effect.gen(function* () {
      const graphs = yield* GraphService;

      const created = yield* graphs.createGraph({
        name: "Render Pipeline",
        description: "Hybrid graph",
        agentId: "agent_1",
        projectId: "project_1",
        nodes: [
          triggerNode(),
          {
            id: "shell",
            kind: "shell",
            label: "Echo",
            config: { argv: nodeJsonScript({ ok: true }), stdoutFormat: "json" },
          },
        ],
        edges: [edge("e1", "trigger", "shell")],
      });
      expect(created.id).toMatch(/^graph_/);
      expect(created.kind).toBe("graph");
      expect(created.enabled).toBe(true);
      expect(created.agentId).toBe("agent_1");

      const routine = yield* graphs.createGraph({
        name: "Daily Routine",
        nodes: [
          triggerNode(),
          {
            id: "agent",
            kind: "agent",
            label: "Summarize",
            config: { agentId: "agent_1", promptTemplate: "Summarize {{content}}" },
          },
        ],
        edges: [edge("e1", "trigger", "agent")],
      });
      expect(routine.kind).toBe("routine");

      expect(yield* graphs.getGraph(created.id)).toEqual(created);
      expect((yield* graphs.listGraphs()).map((graph) => graph.id)).toEqual(
        expect.arrayContaining([created.id, routine.id]),
      );
      expect(yield* graphs.listGraphs({ agentId: "agent_1" })).toHaveLength(1);
      expect(yield* graphs.listGraphs({ projectId: "project_1" })).toHaveLength(1);
      expect(yield* graphs.listGraphs({ agentId: "missing" })).toHaveLength(0);

      const updated = yield* graphs.updateGraph(created.id, {
        name: "Render Pipeline v2",
        enabled: false,
      });
      expect(updated.name).toBe("Render Pipeline v2");
      expect(updated.enabled).toBe(false);
      expect(updated.updatedAt >= created.updatedAt).toBe(true);

      yield* graphs.deleteGraph(created.id);
      expect(yield* graphs.getGraph(created.id)).toBeNull();
      expect((yield* graphs.listGraphs()).map((graph) => graph.id)).toEqual([routine.id]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("executes nodes topologically and gates branches from shell JSON output", () =>
    Effect.gen(function* () {
      const graphs = yield* GraphService;
      const graph = yield* graphs.createGraph({
        name: "Gated Render",
        nodes: [
          triggerNode(),
          {
            id: "probe",
            kind: "shell",
            label: "Probe",
            config: {
              argv: nodeJsonScript({ approved_for_render: true, score: 85, tier: "A" }),
              stdoutFormat: "json",
            },
          },
          {
            id: "gate",
            kind: "gate",
            label: "Quality Gate",
            config: {
              expression: "approved_for_render == true && score >= 70 && tier in A,B",
            },
          },
          {
            id: "render",
            kind: "tool",
            label: "Render",
            config: { tool: "render", args: { quality: "high" } },
          },
          {
            id: "skip",
            kind: "tool",
            label: "Skip",
            config: { tool: "skip_render" },
          },
        ],
        edges: [
          edge("t-p", "trigger", "probe"),
          edge("p-g", "probe", "gate"),
          edge("g-render", "gate", "render", "true"),
          edge("g-skip", "gate", "skip", "false"),
        ],
      });

      const passed = yield* graphs.runGraph(graph.id, { input: { source: "manual" } });
      expect(passed.status).toBe("succeeded");
      expect(passed.triggerKind).toBe("manual");
      expect(passed.nodeStates["trigger"]?.status).toBe("succeeded");
      expect(passed.nodeStates["probe"]?.output).toEqual({
        approved_for_render: true,
        score: 85,
        tier: "A",
      });
      expect(passed.nodeStates["gate"]?.status).toBe("succeeded");
      expect(passed.nodeStates["gate"]?.output).toMatchObject({ matched: true });
      expect(passed.nodeStates["render"]?.status).toBe("succeeded");
      expect(passed.nodeStates["render"]?.output).toMatchObject({ tool: "render" });
      expect(passed.nodeStates["skip"]?.status).toBe("skipped");
      expect(passed.context.score).toBe(85);
      expect(passed.finishedAt).not.toBeNull();

      const failedGate = yield* graphs.createGraph({
        name: "Failing Gate",
        nodes: [
          triggerNode(),
          {
            id: "gate",
            kind: "gate",
            label: "Threshold",
            config: { expression: "score < 70" },
          },
          { id: "low", kind: "tool", label: "Low", config: { tool: "notify_low" } },
          { id: "high", kind: "tool", label: "High", config: { tool: "notify_high" } },
        ],
        edges: [
          edge("t-g", "trigger", "gate"),
          edge("g-low", "gate", "low", "true"),
          edge("g-high", "gate", "high", "false"),
        ],
      });
      const low = yield* graphs.runGraph(failedGate.id, { input: { score: 50 } });
      expect(low.status).toBe("succeeded");
      expect(low.nodeStates["low"]?.status).toBe("succeeded");
      expect(low.nodeStates["high"]?.status).toBe("skipped");

      const runs = yield* graphs.listRuns(graph.id);
      expect(runs).toHaveLength(1);
      expect(runs[0]?.id).toBe(passed.id);
      expect(yield* graphs.getRun(passed.id)).toEqual(passed);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "pauses on human_approval, pings # Inbox, and resumes or fails on resolveApproval",
    () =>
      Effect.gen(function* () {
        const graphs = yield* GraphService;
        const inbox = yield* InboxActivityService;
        const graph = yield* graphs.createGraph({
          name: "Approval Flow",
          nodes: [
            triggerNode(),
            {
              id: "draft",
              kind: "shell",
              label: "Draft",
              config: {
                argv: nodeJsonScript({ content: "Draft body" }),
                stdoutFormat: "json",
              },
            },
            {
              id: "approval",
              kind: "human_approval",
              label: "Approve publish",
              config: {
                title: "Approve publish",
                channelId: "chan_approval",
                description: "Sign off on the draft",
              },
            },
            {
              id: "publish",
              kind: "tool",
              label: "Publish",
              config: { tool: "publish_artifact" },
            },
          ],
          edges: [
            edge("t-d", "trigger", "draft"),
            edge("d-a", "draft", "approval"),
            edge("a-p", "approval", "publish"),
          ],
        });

        const paused = yield* graphs.runGraph(graph.id);
        expect(paused.status).toBe("waiting_approval");
        expect(paused.finishedAt).toBeNull();
        expect(paused.nodeStates["draft"]?.status).toBe("succeeded");
        expect(paused.nodeStates["approval"]?.status).toBe("waiting_approval");
        expect(paused.nodeStates["publish"]?.status).toBe("pending");
        expect(paused.context.content).toBe("Draft body");

        const unread = yield* inbox.listInbox("unread");
        expect(unread).toHaveLength(1);
        expect(unread[0]?.channelId).toBe("chan_approval");
        expect(unread[0]?.summary).toContain("Approve publish");

        const approved = yield* graphs.resolveApproval(paused.id, "approval", "approve", "LGTM");
        expect(approved.status).toBe("succeeded");
        expect(approved.nodeStates["approval"]?.status).toBe("succeeded");
        expect(approved.nodeStates["approval"]?.output).toMatchObject({
          approved: true,
          note: "LGTM",
        });
        expect(approved.nodeStates["publish"]?.status).toBe("succeeded");
        expect(approved.finishedAt).not.toBeNull();

        const secondPaused = yield* graphs.runGraph(graph.id);
        expect(secondPaused.status).toBe("waiting_approval");
        const rejected = yield* graphs.resolveApproval(
          secondPaused.id,
          "approval",
          "reject",
          "Needs changes",
        );
        expect(rejected.status).toBe("failed");
        expect(rejected.error).toBe("Needs changes");
        expect(rejected.nodeStates["approval"]?.status).toBe("failed");
        expect(rejected.nodeStates["publish"]?.status).toBe("skipped");
      }).pipe(Effect.provide(testLayer)),
  );

  it.live("enforces shared and exclusive gpu_lease mutual exclusion", () =>
    Effect.gen(function* () {
      const graphs = yield* GraphService;
      const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "j3-graph-gpu-"));
      const logPath = NodePath.join(tempDir, "lease.log");
      const goPath = `${logPath}.go`;
      const shellScript = (marker: string, holdMs: number) =>
        [
          "node",
          "-e",
          `const fs=require('fs');const log=${JSON.stringify(logPath)};` +
            `fs.appendFileSync(log,${JSON.stringify(`${marker}-start\n`)});` +
            `setTimeout(()=>{fs.appendFileSync(log,${JSON.stringify(`${marker}-end\n`)});},${holdMs});`,
        ] as const;
      const blockingSharedScript = [
        "node",
        "-e",
        `const fs=require('fs');const log=${JSON.stringify(logPath)};const go=${JSON.stringify(goPath)};` +
          `fs.appendFileSync(log,"A-start\\n");` +
          `const wait=()=>{if(fs.existsSync(go)){fs.appendFileSync(log,"A-end\\n");return;}setTimeout(wait,10);};wait();`,
      ] as const;

      const makeLeaseGraph = (
        name: string,
        mode: "shared" | "exclusive",
        argv: ReadonlyArray<string>,
      ) =>
        graphs.createGraph({
          name,
          nodes: [
            triggerNode(),
            {
              id: "lease",
              kind: "gpu_lease",
              label: `${mode} lease`,
              config: { resource: "gpu:clipml-worker", mode },
            },
            {
              id: "work",
              kind: "shell",
              label: "Work",
              config: { argv, timeoutSec: 10 },
            },
          ],
          edges: [edge("t-l", "trigger", "lease"), edge("l-w", "lease", "work")],
        });

      const sharedA = yield* makeLeaseGraph("Shared A", "shared", blockingSharedScript);
      const exclusiveC = yield* makeLeaseGraph("Exclusive C", "exclusive", shellScript("C", 100));
      const sharedB = yield* makeLeaseGraph("Shared B", "shared", shellScript("B", 0));

      yield* Effect.gen(function* () {
        const fiberA = yield* graphs.runGraph(sharedA.id).pipe(Effect.forkChild);
        yield* waitForLog(tempDir, logPath, "A-start");
        const fiberC = yield* graphs.runGraph(exclusiveC.id).pipe(Effect.forkChild);
        // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- gives the exclusive run a turn to queue behind the shared holder before the second shared run arrives.
        yield* Effect.sleep("40 millis");
        const fiberB = yield* graphs.runGraph(sharedB.id).pipe(Effect.forkChild);
        // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- lets the second shared run queue behind the waiting exclusive holder before releasing A.
        yield* Effect.sleep("40 millis");
        NodeFS.writeFileSync(goPath, "go");
        const [runA, runC, runB] = yield* Effect.all([
          Fiber.join(fiberA),
          Fiber.join(fiberC),
          Fiber.join(fiberB),
        ]);
        expect(runA.status).toBe("succeeded");
        expect(runC.status).toBe("succeeded");
        expect(runB.status).toBe("succeeded");
        const lines = NodeFS.readFileSync(logPath, "utf8").trim().split("\n");
        expect(lines).toEqual(["A-start", "A-end", "C-start", "C-end", "B-start", "B-end"]);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            NodeFS.rmSync(tempDir, { recursive: true, force: true });
          }),
        ),
      );
    }).pipe(Effect.provide(testLayer)),
  );
});
