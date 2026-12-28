// oxlint-disable effecttsgo/deterministic-keys effecttsgo/node-builtin-import effecttsgo/global-date-in-effect effecttsgo/global-json-in-effect effecttsgo/effect-fn-opportunity t3code/prefer-effect-fn -- Pre-existing J3 Phase 1 service; incremental cleanup tracked separately.
import * as NodeCrypto from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  J3OperationError,
  type J3Agent,
  type J3CreateAgentInput,
  type J3UpdateAgentInput,
} from "@t3tools/contracts";

import { J3Database } from "./persistence/J3Database.ts";

export interface AgentRegistryServiceShape {
  readonly listAgents: () => Effect.Effect<ReadonlyArray<J3Agent>, J3OperationError>;
  readonly getAgent: (idOrName: string) => Effect.Effect<J3Agent | null, J3OperationError>;
  readonly createAgent: (input: J3CreateAgentInput) => Effect.Effect<J3Agent, J3OperationError>;
  readonly updateAgent: (input: J3UpdateAgentInput) => Effect.Effect<J3Agent, J3OperationError>;
  readonly deleteAgent: (id: string) => Effect.Effect<void, J3OperationError>;
}

export class AgentRegistryService extends Context.Service<
  AgentRegistryService,
  AgentRegistryServiceShape
>()("j3/AgentRegistryService") {}

interface AgentRow {
  readonly id: string;
  readonly name: string;
  readonly kind: "bot" | "daemon";
  readonly trigger_spec: string | null;
  readonly previous_name: string | null;
  readonly system_prompt: string;
  readonly provider_instance_id: string | null;
  readonly model_id: string | null;
  readonly memory_tree_id: string;
  readonly turn_budget_per_hour: number;
  readonly capabilities_json: string;
  readonly created_at: string;
}

const parseCapabilities = (json: string): ReadonlyArray<string> => {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
};

const mapAgentRow = (row: AgentRow): J3Agent => ({
  id: row.id,
  name: row.name,
  kind: row.kind ?? "bot",
  triggerSpec: row.trigger_spec ?? null,
  previousName: row.previous_name ?? null,
  systemPrompt: row.system_prompt,
  providerInstanceId: row.provider_instance_id,
  modelId: row.model_id,
  memoryTreeId: row.memory_tree_id,
  turnBudgetPerHour: row.turn_budget_per_hour,
  capabilities: [...parseCapabilities(row.capabilities_json)],
  createdAt: row.created_at,
});

export const normalizeAgentHandle = (raw: string): string =>
  raw
    .trim()
    .replace(/^@+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");

const toOpError = (prefix: string) => (cause: unknown) =>
  new J3OperationError({
    message: `${prefix}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

export const layer = Layer.effect(
  AgentRegistryService,
  Effect.gen(function* () {
    const { sql } = yield* J3Database;

    const listAgents: AgentRegistryServiceShape["listAgents"] = () =>
      sql<AgentRow>`
        SELECT * FROM j3_agents ORDER BY name ASC
      `.pipe(
        Effect.map((rows) => rows.map(mapAgentRow)),
        Effect.mapError(toOpError("Failed to list agents")),
      );

    const getAgent: AgentRegistryServiceShape["getAgent"] = (idOrName) =>
      Effect.gen(function* () {
        const normalized = normalizeAgentHandle(idOrName);
        const rows = yield* sql<AgentRow>`
          SELECT * FROM j3_agents
          WHERE id = ${idOrName} OR lower(name) = ${normalized}
          LIMIT 1
        `.pipe(Effect.mapError(toOpError("Failed to get agent")));
        return rows[0] ? mapAgentRow(rows[0]) : null;
      });

    const createAgent: AgentRegistryServiceShape["createAgent"] = (input) =>
      Effect.gen(function* () {
        const handle = normalizeAgentHandle(input.name);
        if (!handle) {
          return yield* new J3OperationError({
            message: "Agent name must contain at least one letter or digit",
          });
        }
        const id = `agent_${NodeCrypto.randomUUID().slice(0, 12)}`;
        const memoryTreeId = `mem_thread_${id}`;
        const now = new Date().toISOString();
        const turnBudget = Math.max(1, Math.floor(input.turnBudgetPerHour ?? 30));
        const capabilities = input.capabilities ? [...input.capabilities] : [];
        const providerInstanceId = input.providerInstanceId?.trim() || null;
        const modelId = input.modelId?.trim() || null;

        const kind = input.kind ?? "bot";
        const triggerSpec = input.triggerSpec?.trim() || null;

        yield* sql`
          INSERT INTO j3_agents (
            id, name, kind, trigger_spec, system_prompt, provider_instance_id, model_id,
            memory_tree_id, turn_budget_per_hour, capabilities_json, created_at
          ) VALUES (
            ${id}, ${handle}, ${kind}, ${triggerSpec}, ${input.systemPrompt}, ${providerInstanceId}, ${modelId},
            ${memoryTreeId}, ${turnBudget}, ${JSON.stringify(capabilities)}, ${now}
          )
        `.pipe(Effect.mapError(toOpError(`Failed to create agent "@${handle}"`)));

        return {
          id,
          name: handle,
          kind,
          triggerSpec,
          previousName: null,
          systemPrompt: input.systemPrompt,
          providerInstanceId,
          modelId,
          memoryTreeId,
          turnBudgetPerHour: turnBudget,
          capabilities,
          createdAt: now,
        };
      });

    const updateAgent: AgentRegistryServiceShape["updateAgent"] = (input) =>
      Effect.gen(function* () {
        const existing = yield* getAgent(input.id);
        if (!existing) {
          return yield* new J3OperationError({ message: `Agent not found: ${input.id}` });
        }
        const nextName =
          input.name !== undefined ? normalizeAgentHandle(input.name) : existing.name;
        if (!nextName) {
          return yield* new J3OperationError({
            message: "Agent name must contain at least one letter or digit",
          });
        }
        const nextPrompt = input.systemPrompt ?? existing.systemPrompt;
        const nextProvider =
          input.providerInstanceId !== undefined
            ? input.providerInstanceId?.trim() || null
            : existing.providerInstanceId;
        const nextModel =
          input.modelId !== undefined ? input.modelId?.trim() || null : existing.modelId;
        const nextBudget =
          input.turnBudgetPerHour !== undefined
            ? Math.max(1, Math.floor(input.turnBudgetPerHour))
            : existing.turnBudgetPerHour;
        const nextCaps =
          input.capabilities !== undefined ? [...input.capabilities] : existing.capabilities;

        const nextKind = input.kind ?? existing.kind ?? "bot";
        const nextTrigger =
          input.triggerSpec !== undefined
            ? input.triggerSpec?.trim() || null
            : (existing.triggerSpec ?? null);
        const nextPreviousName =
          nextName !== existing.name ? existing.name : (existing.previousName ?? null);

        yield* sql`
          UPDATE j3_agents
          SET name = ${nextName},
              kind = ${nextKind},
              trigger_spec = ${nextTrigger},
              previous_name = ${nextPreviousName},
              system_prompt = ${nextPrompt},
              provider_instance_id = ${nextProvider},
              model_id = ${nextModel},
              turn_budget_per_hour = ${nextBudget},
              capabilities_json = ${JSON.stringify(nextCaps)}
          WHERE id = ${existing.id}
        `.pipe(Effect.mapError(toOpError("Failed to update agent")));

        return {
          ...existing,
          name: nextName,
          kind: nextKind,
          triggerSpec: nextTrigger,
          previousName: nextPreviousName,
          systemPrompt: nextPrompt,
          providerInstanceId: nextProvider,
          modelId: nextModel,
          turnBudgetPerHour: nextBudget,
          capabilities: nextCaps,
        };
      });

    const deleteAgent: AgentRegistryServiceShape["deleteAgent"] = (id) =>
      Effect.gen(function* () {
        yield* sql`DELETE FROM j3_channel_members WHERE member_kind = 'agent' AND member_id = ${id}`.pipe(
          Effect.mapError(toOpError("Failed to remove agent memberships")),
        );
        yield* sql`DELETE FROM j3_agents WHERE id = ${id}`.pipe(
          Effect.mapError(toOpError("Failed to delete agent")),
        );
      });

    return {
      listAgents,
      getAgent,
      createAgent,
      updateAgent,
      deleteAgent,
    };
  }),
);
