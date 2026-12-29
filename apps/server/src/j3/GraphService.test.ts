// oxlint-disable effecttsgo/node-builtin-import effecttsgo/global-date-in-effect -- GPU lease test writes marker files and runs real child processes; cron tests use fixed Date fixtures.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import {
  J3OperationError,
  ProjectId,
  ThreadId,
  type J3CreateGraphInput,
  type J3GraphEdge,
  type J3GraphNode,
} from "@t3tools/contracts";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { GraphService, layer as graphLayer, matchesCronExpression } from "./GraphService.ts";
import { layer as agentRegistryLayer } from "./AgentRegistryService.ts";
import {
  ChannelOrchestratorService,
  layer as channelOrchestratorLayer,
} from "./ChannelOrchestratorService.ts";
import { InboxActivityService, layer as inboxLayer } from "./InboxActivityService.ts";
import { layer as queueLayer } from "./QueueService.ts";
import { layerMemory } from "./persistence/J3Database.ts";

const baseLayer = inboxLayer.pipe(Layer.provideMerge(layerMemory));
const testLayer = graphLayer.pipe(Layer.provideMerge(baseLayer));
const agentRegistryWithBaseLayer = agentRegistryLayer.pipe(Layer.provideMerge(baseLayer));
const channelLayer = channelOrchestratorLayer.pipe(Layer.provideMerge(agentRegistryWithBaseLayer));
const testLayerWithChannels = graphLayer.pipe(Layer.provideMerge(channelLayer));
const queueWithBaseLayer = queueLayer.pipe(Layer.provideMerge(baseLayer));
const testLayerWithQueue = graphLayer.pipe(Layer.provideMerge(queueWithBaseLayer));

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

interface FakeThreadReply {
  readonly run: {
    readonly id: string;
    readonly status: string;
    readonly output?: { readonly value: unknown; readonly submittedAt: string };
  };
  readonly messages: ReadonlyArray<{ readonly role: string; readonly text: string }>;
}

const makeFakeThreadsLayer = (options: { readonly replies: ReadonlyArray<FakeThreadReply> }) => {
  const sentInputs: Array<ThreadManagementService.ThreadManagementSendInput> = [];
  const replyByRunId = new Map(options.replies.map((reply) => [reply.run.id, reply] as const));
  let nextReplyIndex = 0;
  const service = {
    getThreadShell: (threadId: ThreadId) =>
      Effect.succeed({
        id: threadId,
        projectId: ProjectId.make("project:fake"),
        archivedAt: null,
        deletedAt: null,
        latestRunId: null,
        activeRunId: null,
      }),
    sendToThread: (input: ThreadManagementService.ThreadManagementSendInput) => {
      sentInputs.push(input);
      const reply = options.replies[nextReplyIndex] ?? options.replies.at(-1);
      nextReplyIndex += 1;
      if (reply === undefined) {
        return Effect.fail(new J3OperationError({ message: "No fake thread reply configured" }));
      }
      return Effect.succeed({
        dispatch: {},
        message: { id: input.messageId },
        run: reply.run,
        turnItem: null,
        delivery: "started" as const,
      });
    },
    waitForThread: (input: {
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      readonly runId?: string;
      readonly untilOutput?: boolean;
      readonly timeoutMs: number;
    }) => {
      const reply = input.runId === undefined ? undefined : replyByRunId.get(input.runId);
      return Effect.succeed({
        threadId: input.threadId,
        run: reply?.run ?? null,
        timedOut: false,
      });
    },
    getProjectThreadRecords: (
      input: { readonly projectId: ProjectId; readonly threadId: ThreadId },
      _fields: ReadonlyArray<"messages">,
      filter?: { readonly runIds?: ReadonlyArray<string> },
    ) => {
      const runId = filter?.runIds?.[0];
      const reply = runId === undefined ? undefined : replyByRunId.get(runId);
      return Effect.succeed({
        thread: { id: input.threadId, projectId: input.projectId },
        messages: reply?.messages ?? [],
      });
    },
  };
  return {
    sentInputs,
    layer: Layer.succeed(
      ThreadManagementService.ThreadManagementService,
      service as unknown as ThreadManagementService.ThreadManagementService["Service"],
    ),
  };
};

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
            config: {
              tool: "render",
              args: { quality: "high" },
              command: nodeJsonScript({ rendered: true }),
            },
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
      expect(passed.nodeStates["render"]?.output).toMatchObject({ rendered: true });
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
          {
            id: "low",
            kind: "tool",
            label: "Low",
            config: { tool: "notify_low", command: nodeJsonScript({ ok: true }) },
          },
          {
            id: "high",
            kind: "tool",
            label: "High",
            config: { tool: "notify_high", command: nodeJsonScript({ ok: true }) },
          },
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

  it.effect("auto-parses shell JSON output and routes condition true/false branches", () =>
    Effect.gen(function* () {
      const graphs = yield* GraphService;
      const makeGraph = (name: string, views: number) =>
        graphs.createGraph({
          name,
          nodes: [
            triggerNode(),
            {
              id: "metrics",
              kind: "shell",
              label: "Metrics",
              config: {
                argv: nodeJsonScript({ views, winner: "alpha" }),
              },
            },
            {
              id: "condition",
              kind: "condition",
              label: "Viral?",
              config: {
                expr: 'metrics.json.views > 10000 && metrics.json.winner contains "alp" && truthy(metrics.json.views)',
              },
            },
            {
              id: "high",
              kind: "tool",
              label: "High",
              config: { tool: "celebrate", command: nodeJsonScript({ ok: true }) },
            },
            {
              id: "low",
              kind: "tool",
              label: "Low",
              config: { tool: "archive", command: nodeJsonScript({ ok: true }) },
            },
          ],
          edges: [
            edge("t-m", "trigger", "metrics"),
            edge("m-c", "metrics", "condition"),
            { id: "c-high", from: "condition", to: "high", fromPort: "true" },
            { id: "c-low", from: "condition", to: "low", fromPort: "false" },
          ],
        });

      const highGraph = yield* makeGraph("High views", 15000);
      const highRun = yield* graphs.runGraph(highGraph.id);
      expect(highRun.status).toBe("succeeded");
      expect(highRun.nodeStates["metrics"]?.output).toMatchObject({
        ok: true,
        exitCode: 0,
        json: { views: 15000, winner: "alpha" },
      });
      expect(highRun.nodeStates["condition"]?.output).toEqual({
        passed: true,
        branch: "true",
      });
      expect(highRun.nodeStates["high"]?.status).toBe("succeeded");
      expect(highRun.nodeStates["low"]?.status).toBe("skipped");

      const lowGraph = yield* makeGraph("Low views", 500);
      const lowRun = yield* graphs.runGraph(lowGraph.id);
      expect(lowRun.status).toBe("succeeded");
      expect(lowRun.nodeStates["condition"]?.output).toEqual({
        passed: false,
        branch: "false",
      });
      expect(lowRun.nodeStates["high"]?.status).toBe("skipped");
      expect(lowRun.nodeStates["low"]?.status).toBe("succeeded");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("executes mcp_tool and browser nodes with interpolated typed outputs", () =>
    Effect.gen(function* () {
      const graphs = yield* GraphService;
      const graph = yield* graphs.createGraph({
        name: "Publish Pipeline",
        nodes: [
          triggerNode(),
          {
            id: "queue",
            kind: "mcp_tool",
            label: "Queue add",
            inputType: "json",
            outputType: "json",
            config: {
              toolName: "queue_add",
              args: {
                channelId: "chan_routine",
                title: "Publish {{topic}}",
                priority: 5,
                metadata: { topic: "{{topic}}", labels: ["{{topic}}"] },
              },
            },
          },
          {
            id: "browser",
            kind: "browser",
            label: "Upload",
            inputType: "json",
            outputType: "json",
            config: {
              profileId: "canal2",
              url: "https://studio.example/{{topic}}",
              action: "upload",
              script:
                'process.stdout.write(JSON.stringify({ uploaded: true, topic: "{{topic}}" }))',
            },
          },
        ],
        edges: [edge("t-q", "trigger", "queue"), edge("q-b", "queue", "browser")],
      });

      const run = yield* graphs.runGraph(graph.id, { input: { topic: "rust" } });
      expect(run.status).toBe("succeeded");
      expect(run.nodeStates["queue"]?.output).toMatchObject({
        toolName: "queue_add",
        args: {
          channelId: "chan_routine",
          title: "Publish rust",
          priority: 5,
          metadata: { topic: "rust", labels: ["rust"] },
        },
        status: "executed",
        result: {
          channelId: "chan_routine",
          title: "Publish rust",
          status: "todo",
        },
      });
      expect(run.nodeStates["browser"]?.output).toMatchObject({
        profileId: "canal2",
        url: "https://studio.example/rust",
        action: "upload",
        ok: true,
        json: { uploaded: true, topic: "rust" },
      });
    }).pipe(Effect.provide(testLayerWithQueue)),
  );

  it.effect("tags agent dispatch with Routine header and structured output schema footer", () =>
    Effect.gen(function* () {
      const graphs = yield* GraphService;
      const channels = yield* ChannelOrchestratorService;
      const channel = yield* channels.createChannel({
        kind: "group",
        title: "routine-room",
        agentIds: ["agent_1"],
      });
      const graph = yield* graphs.createGraph({
        name: "Morning Digest",
        agentId: "agent_1",
        nodes: [
          triggerNode(),
          {
            id: "digest",
            kind: "agent",
            label: "Digest",
            outputType: "json",
            outputSchema: { winner: "string", score: "number", publish: "boolean" },
            config: {
              agentId: "agent_1",
              channelId: channel.id,
              promptTemplate: "Summarize {{topic}}",
            },
          },
        ],
        edges: [edge("t-a", "trigger", "digest")],
      });

      const run = yield* graphs.runGraph(graph.id, { input: { topic: "today" } });
      expect(run.status).toBe("succeeded");
      expect(run.nodeStates["digest"]?.status).toBe("succeeded");
      const messages = yield* channels.listMessages(channel.id);
      expect(messages).toHaveLength(1);
      const body = messages[0]?.body ?? "";
      expect(body.startsWith("[Routine: Morning Digest]\n")).toBe(true);
      expect(body).toContain("Summarize today");
      expect(body).toContain("```json");
      expect(body).toContain('"winner"');
      expect(body).toContain('"score"');
      expect(body).toContain('"publish"');
    }).pipe(Effect.provide(testLayerWithChannels)),
  );

  it.effect(
    "agent node inherits graph.agentId, waits for reply, and exposes run.output.value downstream",
    () => {
      const fakeThreads = makeFakeThreadsLayer({
        replies: [
          {
            run: {
              id: "run_output",
              status: "completed",
              output: {
                value: { summary: "all green", action: "ship" },
                submittedAt: "2026-01-01T00:00:00.000Z",
              },
            },
            messages: [{ role: "assistant", text: "Done." }],
          },
        ],
      });
      const layer = graphLayer.pipe(Layer.provideMerge(Layer.merge(fakeThreads.layer, baseLayer)));
      return Effect.gen(function* () {
        const graphs = yield* GraphService;
        const graph = yield* graphs.createGraph({
          name: "Agent Output",
          agentId: "agent_inherited",
          nodes: [
            triggerNode(),
            {
              id: "ag",
              kind: "agent",
              label: "Agent",
              outputSchema: { summary: "string", action: "string" },
              config: { promptTemplate: "Summarize {{topic}}" },
            },
            {
              id: "check",
              kind: "shell",
              label: "Check",
              config: {
                argv: [
                  "node",
                  "-e",
                  'process.stdout.write(JSON.stringify({ summary: "{{ag.summary}}", action: "{{ag.action}}", jsonSummary: "{{ag.json.summary}}", reply: "{{ag.reply}}" }))',
                ],
              },
            },
          ],
          edges: [edge("t-a", "trigger", "ag"), edge("a-c", "ag", "check")],
        });

        const run = yield* graphs.runGraph(graph.id, { input: { topic: "today" } });
        expect(run.status).toBe("succeeded");
        expect(run.nodeStates["ag"]?.output).toMatchObject({
          summary: "all green",
          action: "ship",
          json: { summary: "all green", action: "ship" },
          reply: "Done.",
          dispatch: "thread",
          threadId: "agent_inherited",
          runId: "run_output",
        });
        expect(run.nodeStates["check"]?.output).toMatchObject({
          json: {
            summary: "all green",
            action: "ship",
            jsonSummary: "all green",
            reply: "Done.",
          },
        });
        expect(fakeThreads.sentInputs).toHaveLength(1);
        expect(fakeThreads.sentInputs[0]?.threadId).toBe("agent_inherited");
        expect(fakeThreads.sentInputs[0]?.outputSchema).toEqual({
          type: "object",
          properties: { summary: { type: "string" }, action: { type: "string" } },
          required: ["summary", "action"],
          additionalProperties: false,
        });
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "agent node parses fenced JSON reply text and passes config.outputSchema through",
    () => {
      const fakeThreads = makeFakeThreadsLayer({
        replies: [
          {
            run: { id: "run_fenced", status: "completed" },
            messages: [
              { role: "user", text: "Return JSON" },
              {
                role: "assistant",
                text: 'Here is the result:\n```json\n{"summary":"fenced summary","action":"deploy"}\n```',
              },
            ],
          },
        ],
      });
      const layer = graphLayer.pipe(Layer.provideMerge(Layer.merge(fakeThreads.layer, baseLayer)));
      return Effect.gen(function* () {
        const graphs = yield* GraphService;
        const fullSchema = {
          type: "object",
          properties: { summary: { type: "string" }, action: { type: "string" } },
          required: ["summary", "action"],
          additionalProperties: false,
        };
        const graph = yield* graphs.createGraph({
          name: "Fenced Agent Output",
          agentId: "agent_fenced",
          nodes: [
            triggerNode(),
            {
              id: "ag",
              kind: "agent",
              label: "Agent",
              config: { promptTemplate: "Return JSON", outputSchema: fullSchema },
            },
            {
              id: "check",
              kind: "shell",
              label: "Check",
              config: {
                argv: [
                  "node",
                  "-e",
                  'process.stdout.write(JSON.stringify({ summary: "{{ag.summary}}", action: "{{ag.action}}" }))',
                ],
              },
            },
            {
              id: "condition",
              kind: "condition",
              label: "Condition",
              config: {
                expr: 'check.json.summary == "fenced summary" && check.json.action == "deploy"',
              },
            },
          ],
          edges: [
            edge("t-a", "trigger", "ag"),
            edge("a-c", "ag", "check"),
            edge("c-cond", "check", "condition"),
          ],
        });

        const run = yield* graphs.runGraph(graph.id);
        expect(run.status).toBe("succeeded");
        expect(run.nodeStates["ag"]?.output).toMatchObject({
          summary: "fenced summary",
          action: "deploy",
          json: { summary: "fenced summary", action: "deploy" },
          reply:
            'Here is the result:\n```json\n{"summary":"fenced summary","action":"deploy"}\n```',
          dispatch: "thread",
          threadId: "agent_fenced",
          runId: "run_fenced",
        });
        expect(run.nodeStates["condition"]?.output).toMatchObject({ passed: true });
        expect(fakeThreads.sentInputs[0]?.outputSchema).toEqual(fullSchema);
      }).pipe(Effect.provide(layer));
    },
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
              config: { tool: "publish_artifact", command: nodeJsonScript({ published: true }) },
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
        const flowRef = `flow:${graph.id}?run=${paused.id}&node=approval`;
        expect(unread[0]?.summary).toContain(flowRef);
        const activity = yield* inbox.listActivity();
        expect(activity.some((event) => event.refUri === flowRef)).toBe(true);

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

  it.effect("rejects cycles on createGraph and updateGraph", () =>
    Effect.gen(function* () {
      const graphs = yield* GraphService;
      const shellNode = (id: string): J3GraphNode => ({
        id,
        kind: "shell",
        label: id,
        config: { argv: nodeJsonScript({ ok: true }), stdoutFormat: "json" },
      });
      const createError = yield* graphs
        .createGraph({
          name: "Cyclic",
          nodes: [triggerNode(), shellNode("a"), shellNode("b")],
          edges: [edge("e1", "trigger", "a"), edge("e2", "a", "b"), edge("e3", "b", "a")],
        })
        .pipe(Effect.flip);
      expect(createError.message).toBe("Graph contains a cycle");

      const graph = yield* graphs.createGraph({
        name: "Acyclic",
        nodes: [triggerNode(), shellNode("a"), shellNode("b")],
        edges: [edge("e1", "trigger", "a"), edge("e2", "a", "b")],
      });
      const updateError = yield* graphs
        .updateGraph(graph.id, { edges: [...graph.edges, edge("e3", "b", "a")] })
        .pipe(Effect.flip);
      expect(updateError.message).toBe("Graph contains a cycle");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("interpolates templates in shell argv and tool command", () =>
    Effect.gen(function* () {
      const graphs = yield* GraphService;
      const graph = yield* graphs.createGraph({
        name: "Interpolated CLI",
        nodes: [
          triggerNode(),
          {
            id: "prev",
            kind: "shell",
            label: "Prev",
            config: {
              argv: nodeJsonScript({ answer: "42" }),
            },
          },
          {
            id: "echo",
            kind: "shell",
            label: "Echo",
            config: {
              argv: ["node", "-e", 'process.stdout.write("{{prev.json.answer}}")'],
            },
          },
          {
            id: "toolEcho",
            kind: "tool",
            label: "Tool Echo",
            config: {
              command: [
                "node",
                "-e",
                'process.stdout.write(JSON.stringify({ value: "{{prev.json.answer}}" }))',
              ],
            },
          },
        ],
        edges: [
          edge("t-p", "trigger", "prev"),
          edge("p-e", "prev", "echo"),
          edge("e-t", "echo", "toolEcho"),
        ],
      });
      const run = yield* graphs.runGraph(graph.id);
      expect(run.status).toBe("succeeded");
      expect(run.nodeStates["prev"]?.output).toMatchObject({ json: { answer: "42" } });
      expect(run.nodeStates["echo"]?.output).toMatchObject({ stdout: "42", ok: true });
      expect(run.nodeStates["toolEcho"]?.output).toEqual({ value: "42" });
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("executes inbox_notify nodes into the user inbox", () =>
    Effect.gen(function* () {
      const graphs = yield* GraphService;
      const inbox = yield* InboxActivityService;
      const graph = yield* graphs.createGraph({
        name: "Notify Flow",
        agentId: "agent_notify",
        nodes: [
          triggerNode(),
          {
            id: "notify",
            kind: "inbox_notify",
            label: "Notify user",
            config: {
              title: "Run {{triggerKind}}",
              body: "Payload {{value}}",
              severity: "warning",
              channelId: "chan_notify",
            },
          },
        ],
        edges: [edge("t-n", "trigger", "notify")],
      });
      const run = yield* graphs.runGraph(graph.id, { input: { value: "alpha" } });
      expect(run.status).toBe("succeeded");
      expect(run.nodeStates["notify"]?.output).toEqual({
        notified: true,
        summary: "Run manual: Payload alpha",
        severity: "warning",
      });
      const items = yield* inbox.listInbox("unread");
      expect(items).toHaveLength(1);
      expect(items[0]?.channelId).toBe("chan_notify");
      expect(items[0]?.agentId).toBe("agent_notify");
      expect(items[0]?.summary).toBe("Run manual: Payload alpha");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("runs inbox_ping_user mcp_tool and fails unsupported mcp_tool loud", () =>
    Effect.gen(function* () {
      const graphs = yield* GraphService;
      const inbox = yield* InboxActivityService;
      const pingGraph = yield* graphs.createGraph({
        name: "Ping Flow",
        nodes: [
          triggerNode(),
          {
            id: "ping",
            kind: "mcp_tool",
            label: "Ping",
            config: {
              toolName: "inbox_ping_user",
              args: {
                summary: "Ping {{who}}",
                channelId: "chan_ping",
                agentId: "agent_ping",
              },
            },
          },
        ],
        edges: [edge("t-p", "trigger", "ping")],
      });
      const pingRun = yield* graphs.runGraph(pingGraph.id, { input: { who: "Gabriel" } });
      expect(pingRun.status).toBe("succeeded");
      expect(pingRun.nodeStates["ping"]?.output).toMatchObject({
        toolName: "inbox_ping_user",
        status: "executed",
        result: {
          channelId: "chan_ping",
          agentId: "agent_ping",
          summary: "Ping Gabriel",
        },
      });
      const items = yield* inbox.listInbox("unread");
      expect(
        items.some((item) => item.channelId === "chan_ping" && item.summary === "Ping Gabriel"),
      ).toBe(true);

      const badGraph = yield* graphs.createGraph({
        name: "Bad MCP",
        nodes: [
          triggerNode(),
          {
            id: "bad",
            kind: "mcp_tool",
            label: "Bad",
            config: { toolName: "unknown_tool" },
          },
        ],
        edges: [edge("t-b", "trigger", "bad")],
      });
      const badRun = yield* graphs.runGraph(badGraph.id);
      expect(badRun.status).toBe("failed");
      expect(badRun.nodeStates["bad"]?.error).toContain(
        "Unsupported or unconfigured mcp_tool: unknown_tool",
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("fails loud when queue_add is missing its title", () =>
    Effect.gen(function* () {
      const graphs = yield* GraphService;
      const graph = yield* graphs.createGraph({
        name: "Missing Queue Title",
        agentId: "agent_queue",
        nodes: [
          triggerNode(),
          {
            id: "queue",
            kind: "mcp_tool",
            label: "Queue",
            config: { toolName: "queue_add", args: { channelId: "chan_x" } },
          },
        ],
        edges: [edge("t-q", "trigger", "queue")],
      });
      const run = yield* graphs.runGraph(graph.id);
      expect(run.status).toBe("failed");
      expect(run.nodeStates["queue"]?.error).toContain("requires a non-empty title");
    }).pipe(Effect.provide(testLayerWithQueue)),
  );

  it.effect("fails loud when channel_post is missing its body", () =>
    Effect.gen(function* () {
      const graphs = yield* GraphService;
      const channels = yield* ChannelOrchestratorService;
      const channel = yield* channels.createChannel({
        kind: "group",
        title: "channel-args",
        agentIds: ["agent_1"],
      });
      const graph = yield* graphs.createGraph({
        name: "Missing Post Body",
        agentId: "agent_1",
        nodes: [
          triggerNode(),
          {
            id: "post",
            kind: "mcp_tool",
            label: "Post",
            config: { toolName: "channel_post", args: { channelId: channel.id } },
          },
        ],
        edges: [edge("t-p", "trigger", "post")],
      });
      const run = yield* graphs.runGraph(graph.id);
      expect(run.status).toBe("failed");
      expect(run.nodeStates["post"]?.error).toContain("requires a non-empty body");
    }).pipe(Effect.provide(testLayerWithChannels)),
  );

  it.effect("fails loud for unconfigured tool and browser nodes", () =>
    Effect.gen(function* () {
      const graphs = yield* GraphService;
      const toolGraph = yield* graphs.createGraph({
        name: "Unconfigured Tool",
        nodes: [
          triggerNode(),
          { id: "tool", kind: "tool", label: "Tool", config: { tool: "render" } },
        ],
        edges: [edge("t-t", "trigger", "tool")],
      });
      const toolRun = yield* graphs.runGraph(toolGraph.id);
      expect(toolRun.status).toBe("failed");
      expect(toolRun.nodeStates["tool"]?.error).toBe("CLI tool node requires config.command");

      const browserGraph = yield* graphs.createGraph({
        name: "Unconfigured Browser",
        nodes: [
          triggerNode(),
          { id: "browser", kind: "browser", label: "Browser", config: { action: "open" } },
        ],
        edges: [edge("t-b", "trigger", "browser")],
      });
      const browserRun = yield* graphs.runGraph(browserGraph.id);
      expect(browserRun.status).toBe("failed");
      expect(browserRun.nodeStates["browser"]?.error).toBe(
        "Browser node requires config.url or config.command",
      );

      const scriptBrowserGraph = yield* graphs.createGraph({
        name: "Script Browser Without Script",
        nodes: [
          triggerNode(),
          {
            id: "browser",
            kind: "browser",
            label: "Browser",
            config: { action: "script", url: "https://example.com" },
          },
        ],
        edges: [edge("t-sb", "trigger", "browser")],
      });
      const scriptBrowserRun = yield* graphs.runGraph(scriptBrowserGraph.id);
      expect(scriptBrowserRun.status).toBe("failed");
      expect(scriptBrowserRun.nodeStates["browser"]?.error).toBe(
        "Browser node with action 'script' requires config.script or config.command",
      );
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("reads human_approval prompt and description from config", () =>
    Effect.gen(function* () {
      const graphs = yield* GraphService;
      const inbox = yield* InboxActivityService;
      const graph = yield* graphs.createGraph({
        name: "Prompt Approval",
        nodes: [
          triggerNode(),
          {
            id: "approval",
            kind: "human_approval",
            label: "Fallback label",
            config: {
              prompt: "Approve from prompt",
              description: "Review the draft",
              channelId: "chan_prompt",
            },
          },
        ],
        edges: [edge("t-a", "trigger", "approval")],
      });
      const run = yield* graphs.runGraph(graph.id);
      expect(run.status).toBe("waiting_approval");
      const items = yield* inbox.listInbox("unread");
      expect(items).toHaveLength(1);
      expect(items[0]?.summary).toContain("Approve from prompt");
      expect(items[0]?.summary).toContain("Review the draft");
      expect(items[0]?.summary).not.toContain("Fallback label");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "matches cron expressions with timezone and ticks enabled cron graphs once per minute",
    () =>
      Effect.gen(function* () {
        const graphs = yield* GraphService;
        expect(
          matchesCronExpression("0 12 * * *", new Date("2026-01-15T15:00:00Z"), "America/Recife"),
        ).toBe(true);
        expect(
          matchesCronExpression("0 12 * * *", new Date("2026-01-15T15:01:00Z"), "America/Recife"),
        ).toBe(false);
        expect(matchesCronExpression("*/15 * * * *", new Date("2026-01-15T15:30:00Z"), "UTC")).toBe(
          true,
        );
        expect(matchesCronExpression("*/15 * * * *", new Date("2026-01-15T15:31:00Z"), "UTC")).toBe(
          false,
        );
        expect(
          matchesCronExpression(
            "30 10,18,23 * * *",
            new Date("2026-01-15T21:30:00Z"),
            "America/Recife",
          ),
        ).toBe(true);
        expect(
          matchesCronExpression("0 9-17/2 * * 1-5", new Date("2026-01-15T13:00:00Z"), "UTC"),
        ).toBe(true);
        expect(
          matchesCronExpression("0 9-17/2 * * 1-5", new Date("2026-01-17T13:00:00Z"), "UTC"),
        ).toBe(false);

        const cronGraph = (name: string, enabled: boolean, cron: string): J3CreateGraphInput => ({
          name,
          enabled,
          nodes: [
            {
              id: "trigger",
              kind: "trigger",
              label: "Cron",
              config: { triggerKind: "cron", cron, timezone: "America/Recife" },
            },
            {
              id: "notify",
              kind: "inbox_notify",
              label: "Notify",
              config: { title: `${name} fired`, channelId: `chan_${name}` },
            },
          ],
          edges: [edge("e1", "trigger", "notify")],
        });

        const enabled = yield* graphs.createGraph(cronGraph("enabled", true, "0 12 * * *"));
        const disabled = yield* graphs.createGraph(cronGraph("disabled", false, "0 12 * * *"));
        const otherTime = yield* graphs.createGraph(cronGraph("other", true, "0 13 * * *"));

        const firstTick = yield* graphs.tickScheduledGraphs(new Date("2026-01-15T15:00:05Z"));
        expect(firstTick).toEqual([enabled.id]);
        const sameMinuteTick = yield* graphs.tickScheduledGraphs(new Date("2026-01-15T15:00:45Z"));
        expect(sameMinuteTick).toEqual([]);
        const enabledRuns = yield* graphs.listRuns(enabled.id);
        expect(enabledRuns).toHaveLength(1);
        expect(enabledRuns[0]?.triggerKind).toBe("cron");
        expect(yield* graphs.listRuns(disabled.id)).toHaveLength(0);
        expect(yield* graphs.listRuns(otherTime.id)).toHaveLength(0);
        const nextDayTick = yield* graphs.tickScheduledGraphs(new Date("2026-01-16T15:00:05Z"));
        expect(nextDayTick).toEqual([enabled.id]);
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect("ticks a graph when any of its trigger nodes matches cron", () =>
    Effect.gen(function* () {
      const graphs = yield* GraphService;
      const graph = yield* graphs.createGraph({
        name: "Multi Trigger",
        nodes: [
          {
            id: "manualTrigger",
            kind: "trigger",
            label: "Manual",
            config: { triggerKind: "manual" },
          },
          {
            id: "cronTrigger",
            kind: "trigger",
            label: "Cron",
            config: { triggerKind: "cron", cron: "0 12 * * *", timezone: "America/Recife" },
          },
          {
            id: "notify",
            kind: "inbox_notify",
            label: "Notify",
            config: { title: "multi fired", channelId: "chan_multi" },
          },
        ],
        edges: [edge("e1", "cronTrigger", "notify")],
      });

      const tick = yield* graphs.tickScheduledGraphs(new Date("2026-01-15T15:00:05Z"));
      expect(tick).toEqual([graph.id]);
      expect(yield* graphs.listRuns(graph.id)).toHaveLength(1);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("dedupes cron ticks against persisted runs in the same minute", () =>
    Effect.gen(function* () {
      const graphs = yield* GraphService;
      const graph = yield* graphs.createGraph({
        name: "Every Minute",
        nodes: [
          {
            id: "trigger",
            kind: "trigger",
            label: "Cron",
            config: { triggerKind: "cron", cron: "* * * * *", timezone: "UTC" },
          },
          {
            id: "notify",
            kind: "inbox_notify",
            label: "Notify",
            config: { title: "minute fired", channelId: "chan_minute" },
          },
        ],
        edges: [edge("e1", "trigger", "notify")],
      });

      const existingRun = yield* graphs.runGraph(graph.id, { triggerKind: "cron" });
      expect(existingRun.triggerKind).toBe("cron");
      const tick = yield* graphs.tickScheduledGraphs(new Date(existingRun.startedAt));
      expect(tick).toEqual([]);
      expect(yield* graphs.listRuns(graph.id)).toHaveLength(1);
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
