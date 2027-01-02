import {
  DEFAULT_J3_AGENT_PERMISSIONS,
  DEFAULT_J3_DELEGATION_POLICY,
  type J3AgentPermissions,
  type J3DelegationPolicy,
  resolveJ3AgentPermissions,
} from "@t3tools/contracts";

/**
 * What J3 adds ahead of a thread's turns. The provider layer reads it synchronously on every
 * turn start, and J3's own database sits above that layer, so J3 pushes text in here.
 */
export type J3ThreadContextPart = "bot_and_policy" | "working_set" | "subagents_room";

const PART_ORDER: ReadonlyArray<J3ThreadContextPart> = [
  "bot_and_policy",
  "subagents_room",
  "working_set",
];

const partsByThreadId = new Map<string, Partial<Record<J3ThreadContextPart, string>>>();

export const J3_TOOLS_PLAYBOOK_TEXT = [
  "<j3_tools>",
  "You are running inside J3 Code. Core J3 tools (memo_wake, memo_note, memo_recall, artifact_create, artifact_patch, queue_add, queue_update) are directly available in your tool list; use them instead of ad-hoc workarounds or ephemeral provider-only tools:",
  "- Memory (OptMem): At the start of a new task or session, call memo_wake (or memo_recall) to load prior context before asking questions. Whenever you learn a lasting project fact, architecture decision, or user preference, save it with memo_note so it survives across sessions.",
  "- Deliverables & docs (Artifacts): When writing a report, spec, plan, analysis, or long document for the user to read, create or update a J3 Artifact with artifact_create / artifact_patch (or distill_to_artifact) instead of dumping a raw .md file on disk and asking the user to open it. Only write .md files in the repo when they belong in git.",
  "- Multi-step task tracking (Queue): Do NOT use update_steps, TodoWrite, or ephemeral provider checklists to track project/workspace tasks; use J3's queue_add and queue_update so tasks persist in the J3 Queue pane.",
  "- Visual planning & verification: Load additional J3 tools via tool_search when needed: board_read / board_edit for spatial diagrams or idea boards, graph_create / graph_run for repeatable routines, and ui_verify to verify HTML artifacts or plugins headlessly without opening a browser window.",
  "</j3_tools>",
].join("\n");

const formatFallbackWorkspacePolicy = (threadId: string): string => {
  const effective = getJ3EffectivePolicy(threadId);
  if (effective === null) return "";
  const { policy, permissions } = effective;
  const lines = [
    "<j3_workspace_policy>",
    `- Spawn subagents: ${permissions.spawnSubagents} (max parallel: ${policy.maxParallel}, max depth: ${policy.maxDepth}).`,
  ];
  if (policy.allowedWorkers.length > 0) {
    lines.push(
      `- Allowed subagent models: ${policy.allowedWorkers.join(", ")}. You MUST use delegate_task with one of these models; never use native provider subagent tools.`,
    );
  }
  if (policy.defaultWorker) {
    lines.push(`- Default subagent model: ${policy.defaultWorker}.`);
  }
  lines.push(
    '- When delegating subagents with delegate_task, always pass a short kebab-case topic `room` name (e.g. `room: "site-research"`, `room: "auth-fix"`) to group related subagents under you instead of creating a generic #subagents room. Archive finished subagent rooms with channel_archive.',
  );
  lines.push("</j3_workspace_policy>");
  lines.push(J3_TOOLS_PLAYBOOK_TEXT);
  return lines.join("\n");
};

export const j3TurnContext = (threadId: string): string => {
  const parts = partsByThreadId.get(threadId);
  const botAndPolicy = parts?.bot_and_policy ?? formatFallbackWorkspacePolicy(threadId);
  const resolved: Partial<Record<J3ThreadContextPart, string>> = {
    ...parts,
    ...(botAndPolicy !== "" ? { bot_and_policy: botAndPolicy } : {}),
  };
  return PART_ORDER.map((part) => resolved[part] ?? "")
    .filter((text) => text !== "")
    .join("\n\n");
};

export const setJ3ThreadContextPart = (
  threadId: string,
  part: J3ThreadContextPart,
  text: string,
): void => {
  const trimmed = text.trim();
  const existing = partsByThreadId.get(threadId);
  if (trimmed === "") {
    if (!existing) return;
    delete existing[part];
    if (Object.keys(existing).length === 0) partsByThreadId.delete(threadId);
    return;
  }
  if (existing) {
    existing[part] = trimmed;
  } else {
    partsByThreadId.set(threadId, { [part]: trimmed });
  }
};

export const setJ3TurnContext = (threadId: string, text: string): void => {
  setJ3ThreadContextPart(threadId, "bot_and_policy", text);
};

const registeredBots = new Set<string>();
const roomWorkerToBot = new Map<string, string>();

export const setRegisteredJ3Bot = (threadId: string, registered: boolean): void => {
  if (registered) registeredBots.add(threadId);
  else registeredBots.delete(threadId);
};

export const isRegisteredJ3Bot = (threadId: string): boolean => registeredBots.has(threadId);

export const registerJ3RoomWorkerThread = (roomThreadId: string, botId: string): void => {
  roomWorkerToBot.set(roomThreadId, botId);
};

export const isJ3RoomWorkerThread = (threadId: string): boolean => roomWorkerToBot.has(threadId);

export const resolveJ3BotId = (threadId: string): string =>
  roomWorkerToBot.get(threadId) ?? threadId;

export interface J3CrossDmPingInput {
  readonly sourceThreadId: string;
  readonly messageId: string;
  readonly text: string;
}

type J3CrossDmPingHandler = (input: J3CrossDmPingInput) => void;
let crossDmPingHandler: J3CrossDmPingHandler | null = null;

export const registerJ3CrossDmPingHandler = (handler: J3CrossDmPingHandler | null): void => {
  crossDmPingHandler = handler;
};

export const notifyJ3UserMessageDispatched = (input: J3CrossDmPingInput): void => {
  crossDmPingHandler?.(input);
};

let globalDefaultPolicy: J3DelegationPolicy = DEFAULT_J3_DELEGATION_POLICY;
let globalDefaultPermissions: J3AgentPermissions = DEFAULT_J3_AGENT_PERMISSIONS;
const policyOverridesByThreadId = new Map<string, J3DelegationPolicy>();
let policyEnforcementActive = false;

export const setJ3DefaultPolicy = (
  delegation: J3DelegationPolicy,
  permissions: J3AgentPermissions,
): void => {
  globalDefaultPolicy = { ...DEFAULT_J3_DELEGATION_POLICY, ...delegation, permissions };
  globalDefaultPermissions = { ...DEFAULT_J3_AGENT_PERMISSIONS, ...permissions };
  policyEnforcementActive = true;
};

export const getJ3DefaultPolicy = (): {
  readonly delegation: J3DelegationPolicy;
  readonly permissions: J3AgentPermissions;
} => ({
  delegation: globalDefaultPolicy,
  permissions: globalDefaultPermissions,
});

export const setJ3ThreadPolicyCache = (
  threadId: string,
  policy: J3DelegationPolicy | null,
): void => {
  if (policy === null) {
    policyOverridesByThreadId.delete(threadId);
    return;
  }
  policyOverridesByThreadId.set(threadId, policy);
  policyEnforcementActive = true;
};

/**
 * Returns the effective merged policy + permissions for a thread (resolving room workers back to
 * their owning bot), or null when J3 policy enforcement has not been initialized (e.g. unit tests
 * that run OrchestratorMcpService without J3).
 */
export const getJ3EffectivePolicy = (
  threadId: string,
): {
  readonly policy: J3DelegationPolicy;
  readonly permissions: J3AgentPermissions;
} | null => {
  const ownerId = resolveJ3BotId(threadId);
  const override =
    policyOverridesByThreadId.get(ownerId) ?? policyOverridesByThreadId.get(threadId);
  if (!override && !policyEnforcementActive) return null;
  const merged: J3DelegationPolicy = {
    ...globalDefaultPolicy,
    ...override,
  };
  const permissions = resolveJ3AgentPermissions(override ?? merged, globalDefaultPermissions);
  return {
    policy: { ...merged, permissions },
    permissions,
  };
};

export const resetJ3PolicyCacheForTests = (): void => {
  globalDefaultPolicy = DEFAULT_J3_DELEGATION_POLICY;
  globalDefaultPermissions = DEFAULT_J3_AGENT_PERMISSIONS;
  policyOverridesByThreadId.clear();
  policyEnforcementActive = false;
};
