/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import {
  DEFAULT_J3_DELEGATION_POLICY,
  type EnvironmentId,
  type J3DelegationPolicy,
  type J3IsolationDefault,
  type J3OversightStance,
  type J3SiblingPolicy,
  type J3SwarmEffort,
  type ScheduledTask,
  type ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react";
import { useState } from "react";
import {
  CalendarClockIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderGit2Icon,
  GitForkIcon,
  LayersIcon,
  PlayIcon,
  RobotIcon,
  ShieldCheckIcon,
  UserIcon,
  UsersIcon,
} from "~/classicIcons";
import { scheduleLabel } from "~/components/settings/scheduledTasksSettings.logic";
import { ThreadDetailsSection } from "~/components/chat/ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_META_ACTION_CLASS,
  THREAD_DETAILS_PANEL_ROW_CLASS,
  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
} from "~/components/chat/threadDetailsPanelStyles";
import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Switch } from "~/components/ui/switch";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { useThreadShell } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { j3Api } from "./j3Api";
import { parsePolicy, runJ3, useJ3Workspace } from "./j3Store";

const EFFORT_PRESETS = [
  {
    id: "solo",
    label: "Solo",
    icon: UserIcon,
    patch: { swarmEffort: "solo", mode: "off", maxParallel: 1, siblingPolicy: "off" },
  },
  {
    id: "light",
    label: "Light",
    icon: GitForkIcon,
    patch: { swarmEffort: "light", mode: "subchats", maxParallel: 2 },
  },
  {
    id: "balanced",
    label: "Balanced",
    icon: UsersIcon,
    patch: { swarmEffort: "balanced", mode: "subchats_and_siblings", maxParallel: 5 },
  },
  {
    id: "deep",
    label: "Deep",
    icon: LayersIcon,
    patch: { swarmEffort: "deep", mode: "subchats_and_siblings", maxParallel: 8 },
  },
] as const satisfies ReadonlyArray<{
  readonly id: J3SwarmEffort;
  readonly label: string;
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

/**
 * Agent configuration menu rendered inside ThreadDetailsCard with the exact same
 * section dividers, row rhythm, right-aligned metadata values, and bar styling
 * as the Thread Details hamburger menu.
 */
export function AgentConfigCardBody(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const { environmentId, threadId } = props;
  const threadRef = scopeThreadRef(environmentId, threadId);
  const thread = useThreadShell(threadRef);
  const bot = useJ3Workspace((state) =>
    state.workspace.bots.find((entry) => entry.id === threadId),
  );
  const rawPolicy = useJ3Workspace(
    (state) => state.workspace.policies.find((entry) => entry.threadId === threadId)?.policyJson,
  );
  const policy = parsePolicy(rawPolicy) ?? DEFAULT_J3_DELEGATION_POLICY;
  const effort = resolveEffort(policy);

  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? [];
  const enabledProviders = providers.filter(
    (provider) => provider.enabled && provider.models.length > 0,
  );

  const canOperateTasks = useAtomValue(
    serverEnvironment.runScheduledTaskNow.permissionAtom(environmentId),
  );
  const tasksQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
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
      await setTaskEnabled({ environmentId, input: { id: task.id, enabled } });
    } finally {
      setBusyTaskId(null);
    }
  };

  const triggerTaskNow = async (task: ScheduledTask) => {
    if (busyTaskId !== null || !canOperateTasks) return;
    setBusyTaskId(task.id);
    try {
      await runTaskNow({ environmentId, input: { id: task.id } });
    } finally {
      setBusyTaskId(null);
    }
  };

  const maxAgents = Math.max(1, Math.min(12, policy.maxParallel));
  const sliderPercent = ((maxAgents - 1) / 11) * 100;

  const modelSummary =
    policy.allowedWorkers.length === 0
      ? "Agent picks"
      : policy.allowedWorkers.length === 1
        ? (policy.allowedWorkers[0]?.split("/").slice(1).join("/") ?? policy.allowedWorkers[0])
        : `${policy.allowedWorkers.length} models`;

  return (
    <>
      {/* Identity header row matching the top machine row of ThreadDetailsPanel */}
      <ThreadDetailsSection
        headingId="j3-agent-identity"
        title="Agent"
        showHeading={false}
        separated={false}
      >
        <div
          className={cn(
            "flex h-8 min-w-0 items-center justify-between",
            THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
          )}
        >
          <span className="flex min-w-0 items-center gap-2.5">
            <RobotIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
            <span
              className={cn(
                "truncate text-inbox-title font-medium text-foreground/90",
                THREAD_DETAILS_PANEL_LABEL_CLASS,
              )}
            >
              {bot ? `@${bot.name}` : (thread?.title ?? "Agent")}
            </span>
          </span>
          {bot ? (
            <span className="shrink-0 text-xs text-muted-foreground">Bot</span>
          ) : (
            <button
              type="button"
              onClick={promoteToBot}
              className={cn(
                "inline-flex shrink-0 cursor-pointer items-center",
                THREAD_DETAILS_PANEL_META_ACTION_CLASS,
              )}
            >
              Make bot
            </button>
          )}
        </div>
      </ThreadDetailsSection>

      {/* Swarm & delegation */}
      <ThreadDetailsSection headingId="j3-agent-swarm" title="Swarm">
        <div className="flex flex-col gap-0.5">
          <div className="grid grid-cols-4 gap-1 px-1 pb-2">
            {EFFORT_PRESETS.map((entry) => {
              const active = effort === entry.id;
              return (
                <button
                  key={entry.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => savePolicy({ ...policy, ...entry.patch })}
                  className={cn(
                    "flex cursor-pointer flex-col items-center gap-1 rounded-lg border border-transparent px-1.5 py-2 text-center transition-colors outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.08]",
                    active &&
                      "border-border/70 bg-black/[0.05] text-foreground dark:bg-white/[0.09]",
                  )}
                >
                  <entry.icon
                    aria-hidden
                    className={cn("size-3.5", active ? "text-foreground" : "text-muted-foreground")}
                  />
                  <span className="text-2xs leading-none font-medium">{entry.label}</span>
                </button>
              );
            })}
          </div>

          {effort === "solo" ? null : (
            <>
              {/* Max agents sleek bar slider matching the Context meter row */}
              <div
                className={cn(
                  "flex h-8 min-w-0 items-center gap-2.5",
                  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
                )}
              >
                <UsersIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                <span
                  className={cn(
                    "shrink-0 text-inbox-title font-medium text-foreground/80",
                    THREAD_DETAILS_PANEL_LABEL_CLASS,
                  )}
                >
                  Agents
                </span>
                <div className="relative mx-1 flex h-4 min-w-0 flex-1 items-center">
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-foreground/12">
                    <div
                      className="h-full rounded-full bg-foreground/75 transition-[width] duration-75"
                      style={{ width: `${Math.max(6, sliderPercent)}%` }}
                    />
                  </div>
                  <div
                    aria-hidden
                    className="pointer-events-none absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground shadow-sm ring-1 ring-background transition-[left] duration-75"
                    style={{ left: `${sliderPercent}%` }}
                  />
                  <input
                    type="range"
                    min={1}
                    max={12}
                    step={1}
                    value={maxAgents}
                    aria-label="Max parallel agents"
                    onChange={(event) =>
                      savePolicy({ ...policy, maxParallel: Number(event.currentTarget.value) })
                    }
                    className="absolute inset-0 size-full cursor-pointer opacity-0"
                  />
                </div>
                <span className="w-5 shrink-0 text-right text-xs font-medium text-muted-foreground tabular-nums">
                  {maxAgents}
                </span>
              </div>

              {/* Subagent models checkmark multi-select row */}
              <Popover open={modelPickerOpen} onOpenChange={setModelPickerOpen}>
                <PopoverTrigger
                  render={
                    <button
                      type="button"
                      className={cn(
                        THREAD_DETAILS_PANEL_ROW_CLASS,
                        "flex cursor-pointer items-center justify-between",
                      )}
                    />
                  }
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <LayersIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                    <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>Models</span>
                  </span>
                  <span className="ms-auto flex min-w-0 items-center gap-1 text-xs font-normal text-muted-foreground">
                    <span className="max-w-28 truncate">{modelSummary}</span>
                    <ChevronRightIcon aria-hidden className={THREAD_DETAILS_PANEL_CHEVRON_CLASS} />
                  </span>
                </PopoverTrigger>
                <PopoverPopup align="end" width="md" padding="compact" initialFocus={false}>
                  <div className="flex max-h-72 flex-col gap-0.5 overflow-y-auto py-1">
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
                              <span className="min-w-0 truncate text-foreground">{model.name}</span>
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

              <MenuSelectRow<J3IsolationDefault>
                icon={FolderGit2Icon}
                label="Checkout"
                value={policy.isolation}
                options={[
                  ["shared", "Shared"],
                  ["worktree", "Own worktree"],
                  ["auto", "Agent picks"],
                ]}
                onChange={(isolation) => savePolicy({ ...policy, isolation })}
              />

              <MenuSelectRow<J3SiblingPolicy>
                icon={GitForkIcon}
                label="New threads"
                value={policy.siblingPolicy}
                options={[
                  ["off", "Never"],
                  ["propose", "Ask first"],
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

              <MenuSelectRow<J3OversightStance>
                icon={ShieldCheckIcon}
                label="Review"
                value={policy.oversight === "inbox" ? "review" : policy.oversight}
                options={[
                  ["review", "Agent checks"],
                  ["autonomous", "Trust"],
                ]}
                onChange={(oversight) => savePolicy({ ...policy, oversight })}
              />
            </>
          )}
        </div>
      </ThreadDetailsSection>

      {/* Hooks & schedules (same visual language as Servers in ThreadDetailsPanel) */}
      <ThreadDetailsSection
        headingId="j3-agent-hooks"
        title="Hooks & schedules"
        data-thread-automations-panel=""
      >
        {boundTasks.length === 0 ? (
          <div
            className={cn(
              "flex h-8 items-center justify-between text-xs text-muted-foreground",
              THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
            )}
          >
            <span>No hooks attached</span>
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            {boundTasks.map((task) => (
              <div
                key={task.id}
                className={cn(
                  "flex min-h-10 items-center justify-between gap-2 rounded-lg py-1 transition-colors hover:bg-black/[0.035] dark:hover:bg-white/[0.08]",
                  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
                )}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <CalendarClockIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                  <div className="min-w-0">
                    <div className="truncate text-inbox-title font-medium text-foreground/85">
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
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={`Run ${task.title} now`}
                    disabled={!canOperateTasks || busyTaskId === task.id}
                    onClick={() => void triggerTaskNow(task)}
                  >
                    <PlayIcon className="size-3.5" />
                  </Button>
                  <Switch
                    checked={task.enabled}
                    disabled={!canOperateTasks || busyTaskId === task.id}
                    onCheckedChange={(checked) => void toggleTask(task, checked)}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </ThreadDetailsSection>
    </>
  );
}

function MenuSelectRow<Value extends string>(props: {
  readonly icon: typeof FolderGit2Icon;
  readonly label: string;
  readonly value: Value;
  readonly options: ReadonlyArray<readonly [value: Value, label: string]>;
  readonly onChange: (value: Value) => void;
}) {
  const Icon = props.icon;
  const activeLabel = props.options.find(([value]) => value === props.value)?.[1] ?? props.value;
  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            className={cn(
              THREAD_DETAILS_PANEL_ROW_CLASS,
              "flex cursor-pointer items-center justify-between",
            )}
          />
        }
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <Icon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
          <span className={cn("truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>{props.label}</span>
        </span>
        <span className="ms-auto flex shrink-0 items-center gap-1 text-xs font-normal text-muted-foreground">
          <span>{activeLabel}</span>
          <ChevronDownIcon aria-hidden className={THREAD_DETAILS_PANEL_CHEVRON_CLASS} />
        </span>
      </MenuTrigger>
      <MenuPopup align="end">
        {props.options.map(([value, label]) => (
          <MenuItem key={value} onClick={() => props.onChange(value)}>
            <span className="flex-1">{label}</span>
            {value === props.value ? <CheckIcon className="size-3.5 text-primary" /> : null}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}
