/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import {
  DEFAULT_J3_DELEGATION_POLICY,
  type J3DelegationPolicy,
  type J3IsolationDefault,
  type J3OversightStance,
  type J3SiblingPolicy,
  type J3SwarmEffort,
  type ScheduledTask,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react";
import { useState } from "react";
import {
  BotIcon,
  CalendarClockIcon,
  CheckIcon,
  ChevronDownIcon,
  GitForkIcon,
  LayersIcon,
  PlayIcon,
  UserIcon,
  UsersIcon,
} from "~/classicIcons";
import { scheduleLabel } from "~/components/settings/scheduledTasksSettings.logic";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Switch } from "~/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { useThreadShell } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { j3Api } from "../j3Api";
import { parsePolicy, runJ3, useJ3Workspace } from "../j3Store";

const EFFORT_PRESETS = [
  {
    id: "solo",
    label: "Solo",
    detail: "Works alone",
    icon: UserIcon,
    patch: { swarmEffort: "solo", mode: "off", maxParallel: 1, siblingPolicy: "off" },
  },
  {
    id: "light",
    label: "Light",
    detail: "1-2 helpers",
    icon: GitForkIcon,
    patch: { swarmEffort: "light", mode: "subchats", maxParallel: 2 },
  },
  {
    id: "balanced",
    label: "Balanced",
    detail: "Splits work",
    icon: UsersIcon,
    patch: { swarmEffort: "balanced", mode: "subchats_and_siblings", maxParallel: 5 },
  },
  {
    id: "deep",
    label: "Deep",
    detail: "Full fan-out",
    icon: LayersIcon,
    patch: { swarmEffort: "deep", mode: "subchats_and_siblings", maxParallel: 8 },
  },
] as const satisfies ReadonlyArray<{
  readonly id: J3SwarmEffort;
  readonly label: string;
  readonly detail: string;
  readonly icon: typeof UserIcon;
  readonly patch: Partial<J3DelegationPolicy>;
}>;

function resolveEffort(policy: J3DelegationPolicy): J3SwarmEffort {
  if (policy.swarmEffort) return policy.swarmEffort;
  if (policy.mode === "off") return "solo";
  if (policy.maxParallel <= 2) return "light";
  if (policy.maxParallel >= 8) return "deep";
  return "balanced";
}

export function AgentConfigPane(props: {
  readonly threadRef: ScopedThreadRef;
  readonly visible: boolean;
}) {
  const { threadRef } = props;
  const threadId = threadRef.threadId;
  const thread = useThreadShell(threadRef);
  const bot = useJ3Workspace((state) =>
    state.workspace.bots.find((entry) => entry.id === threadId),
  );
  const rawPolicy = useJ3Workspace(
    (state) => state.workspace.policies.find((entry) => entry.threadId === threadId)?.policyJson,
  );
  const policy = parsePolicy(rawPolicy) ?? DEFAULT_J3_DELEGATION_POLICY;
  const effort = resolveEffort(policy);

  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(threadRef.environmentId)) ?? [];
  const enabledProviders = providers.filter(
    (provider) => provider.enabled && provider.models.length > 0,
  );

  const canOperateTasks = useAtomValue(
    serverEnvironment.runScheduledTaskNow.permissionAtom(threadRef.environmentId),
  );
  const tasksQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId: threadRef.environmentId, input: {} }),
    useMessages(),
  );
  const setTaskEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "agent hook toggle",
  });
  const runTaskNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "agent hook run now",
  });
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const messages = useMessages();
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);

  const boundTasks = (tasksQuery.data?.tasks ?? []).filter((task) => task.threadId === threadId);

  const savePolicy = (next: J3DelegationPolicy) =>
    void runJ3("Could not update agent config", () => j3Api.setThreadPolicy(threadId, next));

  const toggleAllowedModel = (modelKey: string) => {
    const exists = policy.allowedWorkers.includes(modelKey);
    const nextAllowed = exists
      ? policy.allowedWorkers.filter((key) => key !== modelKey)
      : [...policy.allowedWorkers, modelKey];
    savePolicy({
      ...policy,
      allowedWorkers: nextAllowed,
      defaultWorker: nextAllowed[0] ?? null,
    });
  };

  const setAgentPicksModels = () => {
    savePolicy({
      ...policy,
      allowedWorkers: [],
      defaultWorker: null,
    });
  };

  const promoteToBot = () => {
    if (bot) return;
    void runJ3("Could not promote to bot", () => j3Api.makeBot(threadId));
  };

  const toggleTask = async (task: ScheduledTask, enabled: boolean) => {
    if (busyTaskId !== null || !canOperateTasks) return;
    setBusyTaskId(task.id);
    try {
      await setTaskEnabled({
        environmentId: threadRef.environmentId,
        input: { id: task.id, enabled },
      });
    } finally {
      setBusyTaskId(null);
    }
  };

  const triggerTaskNow = async (task: ScheduledTask) => {
    if (busyTaskId !== null || !canOperateTasks) return;
    setBusyTaskId(task.id);
    try {
      await runTaskNow({
        environmentId: threadRef.environmentId,
        input: { id: task.id },
      });
    } finally {
      setBusyTaskId(null);
    }
  };

  const modelSummary =
    policy.allowedWorkers.length === 0
      ? "Agent picks"
      : policy.allowedWorkers.length === 1
        ? (policy.allowedWorkers[0]?.split("/").slice(1).join("/") ?? policy.allowedWorkers[0])
        : `${policy.allowedWorkers.length} models`;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3.5 py-3">
      <div className="flex flex-col gap-5">
        {/* Identity */}
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                <BotIcon className="size-4" />
              </div>
              <div className="min-w-0">
                <div className="truncate text-sm font-medium text-foreground">
                  {bot ? `@${bot.name}` : (thread?.title ?? "Agent")}
                </div>
                <div className="text-2xs text-muted-foreground">
                  {bot ? "Persistent bot" : "Thread agent"}
                </div>
              </div>
            </div>
            {bot ? (
              <span className="rounded-md border border-border/60 bg-muted/40 px-2 py-0.5 text-2xs font-medium text-muted-foreground">
                Persistent
              </span>
            ) : (
              <Button size="xs" variant="ghost-muted" onClick={promoteToBot}>
                Make bot
              </Button>
            )}
          </div>
        </section>

        {/* Swarm & Delegation */}
        <section className="flex flex-col gap-3 border-t border-border/60 pt-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-medium text-muted-foreground">Swarm & delegation</h3>
            <span className="text-2xs text-muted-foreground">Soft guidance</span>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            {EFFORT_PRESETS.map((entry) => {
              const active = effort === entry.id;
              return (
                <button
                  key={entry.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => savePolicy({ ...policy, ...entry.patch })}
                  className={cn(
                    "flex cursor-pointer flex-col items-start gap-1 rounded-lg border border-transparent bg-muted/35 p-2.5 text-left transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                    active && "border-border bg-fill-active",
                  )}
                >
                  <entry.icon className="size-3.5 text-muted-foreground" />
                  <span className="text-xs font-medium text-foreground">{entry.label}</span>
                  <span className="text-2xs leading-tight text-muted-foreground">
                    {entry.detail}
                  </span>
                </button>
              );
            })}
          </div>

          {effort === "solo" ? null : (
            <div className="flex flex-col gap-3 pt-1">
              {/* Max agents slider */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">Max agents</span>
                  <span className="font-medium text-foreground tabular-nums">
                    {policy.maxParallel}
                  </span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={12}
                  step={1}
                  value={Math.max(1, Math.min(12, policy.maxParallel))}
                  aria-label="Max parallel agents"
                  onChange={(event) =>
                    savePolicy({ ...policy, maxParallel: Number(event.currentTarget.value) })
                  }
                  className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-muted accent-primary"
                />
                <div className="flex justify-between text-2xs text-muted-foreground/75 tabular-nums">
                  <span>1</span>
                  <span>6</span>
                  <span>12</span>
                </div>
              </div>

              {/* Subagent models checkmark multi-select */}
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">Subagent models</span>
                <Popover open={modelPickerOpen} onOpenChange={setModelPickerOpen}>
                  <PopoverTrigger
                    render={
                      <Button size="xs" variant="outline" className="max-w-44 justify-between" />
                    }
                  >
                    <span className="truncate">{modelSummary}</span>
                    <ChevronDownIcon className="size-3 shrink-0 opacity-60" />
                  </PopoverTrigger>
                  <PopoverPopup align="end" width="md" padding="compact" initialFocus={false}>
                    <div className="flex max-h-72 flex-col gap-1 overflow-y-auto py-1">
                      <button
                        type="button"
                        onClick={setAgentPicksModels}
                        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-fill-hover"
                      >
                        <span className="font-medium text-foreground">Agent picks</span>
                        {policy.allowedWorkers.length === 0 ? (
                          <CheckIcon className="size-3.5 text-primary" />
                        ) : null}
                      </button>
                      {enabledProviders.map((provider) => (
                        <div
                          key={provider.instanceId}
                          className="mt-1 border-t border-border/50 pt-1.5"
                        >
                          <div className="px-2 pb-1 text-2xs font-medium text-muted-foreground">
                            {provider.displayName ?? provider.driver}
                          </div>
                          {provider.models.map((model) => {
                            const key = `${provider.instanceId}/${model.slug}`;
                            const checked = policy.allowedWorkers.includes(key);
                            return (
                              <button
                                key={key}
                                type="button"
                                onClick={() => toggleAllowedModel(key)}
                                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-fill-hover"
                              >
                                <span className="min-w-0 truncate text-foreground">
                                  {model.name}
                                </span>
                                <span className="flex size-4 shrink-0 items-center justify-center">
                                  {checked ? <CheckIcon className="size-3.5 text-primary" /> : null}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  </PopoverPopup>
                </Popover>
              </div>

              <Choice<J3IsolationDefault>
                label="Checkout"
                value={policy.isolation}
                options={[
                  ["shared", "Shared"],
                  ["worktree", "Own"],
                  ["auto", "Agent picks"],
                ]}
                onChange={(isolation) => savePolicy({ ...policy, isolation })}
              />

              <Choice<J3SiblingPolicy>
                label="New threads"
                value={policy.siblingPolicy}
                options={[
                  ["off", "Never"],
                  ["propose", "Ask"],
                  ["auto", "Freely"],
                ]}
                onChange={(siblingPolicy) =>
                  savePolicy({
                    ...policy,
                    siblingPolicy,
                    mode: siblingPolicy === "off" ? "subchats" : "subchats_and_siblings",
                  })
                }
              />

              <Choice<J3OversightStance>
                label="Review"
                value={policy.oversight === "inbox" ? "review" : policy.oversight}
                options={[
                  ["review", "Agent checks"],
                  ["autonomous", "Trust"],
                ]}
                onChange={(oversight) => savePolicy({ ...policy, oversight })}
              />
            </div>
          )}
        </section>

        {/* Daemon Hooks & Schedules */}
        <section className="flex flex-col gap-2.5 border-t border-border/60 pt-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-medium text-muted-foreground">Hooks & schedules</h3>
            <span className="text-2xs text-muted-foreground tabular-nums">{boundTasks.length}</span>
          </div>
          {boundTasks.length === 0 ? (
            <p className="text-xs text-muted-foreground/80">
              No webhooks or recurring schedules attached to this agent yet.
            </p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {boundTasks.map((task) => (
                <li
                  key={task.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/25 px-2.5 py-2"
                >
                  <div className="flex min-w-0 items-start gap-2">
                    <CalendarClockIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium text-foreground">
                        {task.title}
                      </div>
                      <div className="truncate text-2xs text-muted-foreground">
                        {scheduleLabel(
                          task.schedule,
                          timestampFormat,
                          undefined,
                          task.nextRunAt,
                          messages,
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={`Run ${task.title} now`}
                      disabled={!canOperateTasks || busyTaskId === task.id}
                      onClick={() => void triggerTaskNow(task)}
                    >
                      <PlayIcon className="size-3" />
                    </Button>
                    <Switch
                      checked={task.enabled}
                      disabled={!canOperateTasks || busyTaskId === task.id}
                      onCheckedChange={(checked) => void toggleTask(task, checked)}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function Choice<Value extends string>(props: {
  readonly label: string;
  readonly value: Value;
  readonly options: ReadonlyArray<readonly [value: Value, label: string]>;
  readonly onChange: (value: Value) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-xs text-muted-foreground">{props.label}</span>
      <ToggleGroup
        size="xs"
        variant="segmented"
        value={[props.value]}
        onValueChange={(values) => {
          const next = values[0];
          if (next) props.onChange(next as Value);
        }}
      >
        {props.options.map(([value, label]) => (
          <ToggleGroupItem key={value} value={value}>
            {label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}
