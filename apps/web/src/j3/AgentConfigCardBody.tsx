/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import {
  DEFAULT_J3_AGENT_PERMISSIONS,
  DEFAULT_J3_DELEGATION_POLICY,
  type EnvironmentId,
  type J3AgentPermissions,
  type J3DelegationPolicy,
  type J3DmDeliveryMode,
  type J3IsolationDefault,
  type J3OversightStance,
  type J3SiblingPolicy,
  type J3SwarmEffort,
  type RuntimeMode,
  type ScheduledTask,
  type ThreadId,
  resolveJ3AgentPermissions,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react";
import { useState } from "react";
import {
  ArrowLeftIcon,
  BrainIcon,
  CalendarClockIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  FileTextIcon,
  FolderGit2Icon,
  GitBranchIcon,
  GitForkIcon,
  Globe2,
  LayersIcon,
  PlayIcon,
  PlusIcon,
  RobotIcon,
  ShieldCheckIcon,
  UserIcon,
  UsersIcon,
  Volume2Icon,
  VolumeXIcon,
} from "~/classicIcons";
import { scheduleLabel } from "~/components/settings/scheduledTasksSettings.logic";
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
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Switch } from "~/components/ui/switch";
import { useClientSettings } from "~/hooks/useSettings";
import { useBrowserDefaults } from "~/browser/browserDefaults";
import { useComposerDraftStore } from "~/composerDraftStore";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useThreadShell } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { j3Api } from "./j3Api";
import {
  AgentPermissionsMatrix,
  permissionSummaryLabel,
  permissionsEqual,
} from "./AgentPermissionsControls";
import { memoryTreeOf, parsePolicy, runJ3, threadChannelId, useJ3Workspace } from "./j3Store";
import { SharedMediaSubmenu, SharedMediaSummaryRows } from "./SharedMediaSection";
import { useJ3Query } from "./useJ3Query";

type AgentSubView =
  | "root"
  | "permissions"
  | "swarm"
  | "models"
  | "instructions"
  | "media"
  | "routines";

const EFFORT_PRESETS: ReadonlyArray<{
  readonly id: J3SwarmEffort;
  readonly label: string;
  readonly hint: string;
  readonly icon: typeof UserIcon;
}> = [
  { id: "solo", label: "Solo", hint: "Never", icon: UserIcon },
  { id: "light", label: "Light", hint: "Rarely", icon: GitForkIcon },
  { id: "balanced", label: "Balanced", hint: "As needed", icon: UsersIcon },
  { id: "deep", label: "Deep", hint: "Eagerly", icon: LayersIcon },
];

function resolveEffort(policy: J3DelegationPolicy): J3SwarmEffort {
  if (policy.swarmEffort) return policy.swarmEffort;
  if (policy.mode === "off") return "solo";
  return "balanced";
}

function effortLabel(effort: J3SwarmEffort): string {
  return EFFORT_PRESETS.find((entry) => entry.id === effort)?.label ?? "Balanced";
}

/**
 * Agent configuration menu rendered inside ThreadDetailsCard using the exact
 * [data-details-stack] / [data-workspace-tray] / [data-workspace-rows] structure
 * so its surface color, borders, dividers, and density match ThreadDetailsPanel 1:1.
 */
export function AgentConfigCardBody(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const { environmentId, threadId } = props;
  const threadRef = scopeThreadRef(environmentId, threadId);
  const channelId = threadChannelId(threadId);
  const treeId = memoryTreeOf(channelId);
  const thread = useThreadShell(threadRef);
  const bot = useJ3Workspace((state) =>
    state.workspace.bots.find((entry) => entry.id === threadId),
  );
  const rawPolicy = useJ3Workspace(
    (state) => state.workspace.policies.find((entry) => entry.threadId === threadId)?.policyJson,
  );
  const globalDefaultPermissions = useJ3Workspace(
    (state) => state.workspace.defaultPermissions ?? DEFAULT_J3_AGENT_PERMISSIONS,
  );
  const globalDefaultDelegation = useJ3Workspace(
    (state) => state.workspace.defaultDelegationPolicy ?? DEFAULT_J3_DELEGATION_POLICY,
  );
  const parsedOverride = parsePolicy(rawPolicy);
  const policy: J3DelegationPolicy = parsedOverride
    ? { ...globalDefaultDelegation, ...parsedOverride }
    : globalDefaultDelegation;
  const permissions: J3AgentPermissions = resolveJ3AgentPermissions(
    parsedOverride ?? policy,
    globalDefaultPermissions,
  );
  const permissionsDifferFromDefault = !permissionsEqual(permissions, globalDefaultPermissions);
  const effort = resolveEffort(policy);
  const dmDelivery: J3DmDeliveryMode = policy.dmDelivery ?? "wake";
  const muted = policy.muted === true;
  const browserProfiles = useBrowserDefaults().profiles;
  const boundBrowserProfileId = policy.browserProfileId ?? null;

  const [nav, setNav] = useState<{
    readonly view: AgentSubView;
    readonly dir: "forward" | "back" | null;
  }>({ view: "root", dir: null });
  const [moreOpen, setMoreOpen] = useState(false);
  const [draftInstructions, setDraftInstructions] = useState<string | null>(null);
  const [savingInstructions, setSavingInstructions] = useState(false);
  const [napping, setNapping] = useState(false);

  const go = (view: AgentSubView, dir: "forward" | "back") => setNav({ view, dir });

  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? [];
  const enabledProviders = providers.filter(
    (provider) => provider.enabled && provider.models.length > 0,
  );

  const memoryQuery = useJ3Query(
    `mem-count:${treeId}`,
    () => j3Api.optMemWake(treeId, 1).catch(() => null),
    { visible: true },
  );
  const graphsQuery = useJ3Query(
    `agent-graphs:${threadId}`,
    () => j3Api.listGraphs({ agentId: threadId }).catch(() => []),
    { visible: true },
  );
  const agentGraphs = graphsQuery.data ?? [];
  const [busyGraphId, setBusyGraphId] = useState<string | null>(null);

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

  const boundTasks = (tasksQuery.data?.tasks ?? []).filter((task) => task.threadId === threadId);

  const savePolicy = (next: J3DelegationPolicy) =>
    void runJ3("Could not update agent config", () => j3Api.setThreadPolicy(threadId, next));

  /** Effort controls ONLY how readily the agent spawns subagents; never overwrites maxParallel. */
  const setEffort = (nextEffort: J3SwarmEffort) => {
    const nextMode =
      nextEffort === "solo"
        ? "off"
        : policy.siblingPolicy === "off"
          ? "subchats"
          : "subchats_and_siblings";
    savePolicy({
      ...policy,
      swarmEffort: nextEffort,
      mode: nextMode,
    });
  };

  const setDmDelivery = (nextDelivery: J3DmDeliveryMode) => {
    if (nextDelivery === dmDelivery) return;
    savePolicy({
      ...policy,
      dmDelivery: nextDelivery,
    });
  };

  const setMuted = (nextMuted: boolean) => {
    if (nextMuted === muted) return;
    savePolicy({
      ...policy,
      muted: nextMuted,
    });
  };

  const setBrowserProfileId = (nextProfileId: string | null) => {
    if (nextProfileId === boundBrowserProfileId) return;
    savePolicy({
      ...policy,
      browserProfileId: nextProfileId,
    });
  };

  const savePermissions = (nextPermissions: J3AgentPermissions) => {
    savePolicy({
      ...policy,
      permissions: nextPermissions,
      mode:
        nextPermissions.spawnSubagents === "deny"
          ? "off"
          : nextPermissions.spawnSubagents === "ask"
            ? "ask"
            : nextPermissions.siblingThreads === "deny"
              ? "subchats"
              : "subchats_and_siblings",
      siblingPolicy:
        nextPermissions.siblingThreads === "deny"
          ? "off"
          : nextPermissions.siblingThreads === "allow"
            ? "auto"
            : "propose",
    });
    // Correlate workspace file/shell permissions with T3's thread execution runtimeMode.
    const nextRuntimeMode: RuntimeMode =
      nextPermissions.files === "allow" && nextPermissions.shell === "allow"
        ? "full-access"
        : nextPermissions.files === "allow"
          ? "auto-accept-edits"
          : "approval-required";
    useComposerDraftStore.getState().setRuntimeMode(threadRef, nextRuntimeMode);
  };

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
    savePolicy({ ...policy, allowedWorkers: [], defaultWorker: null });
  };

  const promotePersistent = () => {
    if (bot) return;
    void runJ3("Could not make agent persistent", () => j3Api.makeBot(threadId));
  };

  const saveInstructions = async () => {
    if (!bot || draftInstructions === null) return;
    setSavingInstructions(true);
    try {
      await runJ3("Could not save instructions", () =>
        j3Api.updateAgent({ id: bot.id, systemPrompt: draftInstructions }),
      );
      setDraftInstructions(null);
      go("root", "back");
    } finally {
      setSavingInstructions(false);
    }
  };

  const triggerNap = async () => {
    if (napping) return;
    setNapping(true);
    try {
      await runJ3("Could not run memory nap", () => j3Api.optMemNap({ treeId }));
      void memoryQuery.reload();
    } finally {
      setNapping(false);
    }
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

  const maxSubagents = Math.max(1, Math.min(12, policy.maxParallel));
  const sliderPercent = ((maxSubagents - 1) / 11) * 100;

  const modelSummary =
    policy.allowedWorkers.length === 0
      ? "Agent picks"
      : policy.allowedWorkers.length === 1
        ? (policy.allowedWorkers[0]?.split("/").slice(1).join("/") ?? policy.allowedWorkers[0])
        : `${policy.allowedWorkers.length} models`;

  const swarmSummary = effort === "solo" ? "Solo" : `${effortLabel(effort)} · max ${maxSubagents}`;

  const roleBadge = bot?.kind === "daemon" ? "Daemon" : null;
  const memoryLeafCount = memoryQuery.data?.totalEntries ?? 0;
  const instructionsPreview = bot?.systemPrompt?.trim()
    ? bot.systemPrompt.trim().split("\n")[0]?.slice(0, 26)
    : "Default";

  if (nav.view === "media") {
    return (
      <SharedMediaSubmenu
        channelId={channelId}
        panelRef={threadRef}
        onBack={() => go("root", "back")}
      />
    );
  }

  if (nav.view === "permissions") {
    return (
      <div className="flex flex-col" data-details-stack data-j3-drill={nav.dir ?? "forward"}>
        <section data-workspace-tray className="flex flex-col">
          <div data-workspace-rows>
            <div data-thread-details-block>
              <div className="flex items-center justify-between gap-1">
                <button
                  type="button"
                  onClick={() => go("root", "back")}
                  className={cn(
                    THREAD_DETAILS_PANEL_ROW_CLASS,
                    "flex flex-1 cursor-pointer items-center gap-2 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
                  )}
                >
                  <ArrowLeftIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                  <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>Permissions</span>
                </button>
                {permissionsDifferFromDefault ? (
                  <button
                    type="button"
                    onClick={() => savePermissions(globalDefaultPermissions)}
                    className={cn(
                      "me-1 inline-flex shrink-0 cursor-pointer items-center outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
                      THREAD_DETAILS_PANEL_META_ACTION_CLASS,
                    )}
                  >
                    Use defaults
                  </button>
                ) : null}
              </div>
            </div>
          </div>
          <div data-workspace-rows>
            <div data-thread-details-block className="py-1">
              <AgentPermissionsMatrix
                compact
                permissions={permissions}
                onChange={savePermissions}
              />
            </div>
          </div>
        </section>
      </div>
    );
  }

  if (nav.view === "models") {
    return (
      <div className="flex flex-col" data-details-stack data-j3-drill="forward">
        <section data-workspace-tray className="flex flex-col">
          <div data-workspace-rows>
            <div data-thread-details-block>
              <button
                type="button"
                onClick={() => go("swarm", "back")}
                className={cn(
                  THREAD_DETAILS_PANEL_ROW_CLASS,
                  "flex cursor-pointer items-center gap-2",
                )}
              >
                <ArrowLeftIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>Subagent models</span>
              </button>
            </div>
          </div>
          <div data-workspace-rows>
            <div data-thread-details-block>
              <button
                type="button"
                onClick={setAgentPicksModels}
                className={cn(
                  THREAD_DETAILS_PANEL_ROW_CLASS,
                  "flex cursor-pointer items-center justify-between",
                )}
              >
                <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>Agent picks</span>
                {policy.allowedWorkers.length === 0 ? (
                  <CheckIcon aria-hidden className="ms-auto size-3.5 text-foreground" />
                ) : null}
              </button>
            </div>
          </div>
          {enabledProviders.map((provider) => (
            <div key={provider.instanceId} data-workspace-rows>
              <div data-thread-details-block>
                <div className="px-2.5 pt-1 pb-0.5 text-2xs font-medium text-muted-foreground">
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
                      className={cn(
                        THREAD_DETAILS_PANEL_ROW_CLASS,
                        "flex cursor-pointer items-center justify-between",
                      )}
                    >
                      <span className="min-w-0 truncate text-xs font-normal text-foreground/85">
                        {model.name}
                      </span>
                      <span className="ms-auto flex size-4 shrink-0 items-center justify-center">
                        {checked ? (
                          <CheckIcon aria-hidden className="size-3.5 text-foreground" />
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </section>
      </div>
    );
  }

  if (nav.view === "instructions") {
    const value = draftInstructions ?? bot?.systemPrompt ?? "";
    return (
      <div className="flex flex-col" data-details-stack data-j3-drill="forward">
        <section data-workspace-tray className="flex flex-col">
          <div data-workspace-rows>
            <div data-thread-details-block>
              <button
                type="button"
                onClick={() => {
                  setDraftInstructions(null);
                  go("root", "back");
                }}
                className={cn(
                  THREAD_DETAILS_PANEL_ROW_CLASS,
                  "flex cursor-pointer items-center gap-2",
                )}
              >
                <ArrowLeftIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>Instructions</span>
              </button>
            </div>
          </div>
          <div data-workspace-rows>
            <div data-thread-details-block>
              {bot ? (
                <div className="flex flex-col gap-2 px-1.5 py-1.5">
                  <textarea
                    rows={6}
                    value={value}
                    onChange={(event) => setDraftInstructions(event.currentTarget.value)}
                    placeholder="Role, habits, and persistent instructions for this agent..."
                    className="w-full resize-none rounded-lg border border-border/60 bg-background/60 p-2 text-xs leading-relaxed text-foreground outline-none focus:border-ring"
                  />
                  <div className="flex justify-end gap-1.5">
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      onClick={() => {
                        setDraftInstructions(null);
                        go("root", "back");
                      }}
                    >
                      Cancel
                    </Button>
                    <Button
                      size="xs"
                      disabled={savingInstructions || draftInstructions === null}
                      onClick={() => void saveInstructions()}
                    >
                      Save
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-2 px-2.5 py-2 text-xs text-muted-foreground">
                  <p>Make this chat a persistent agent to give it standing instructions.</p>
                  <div>
                    <Button size="xs" variant="outline" onClick={promotePersistent}>
                      Make persistent
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
    );
  }

  if (nav.view === "swarm") {
    return (
      <div className="flex flex-col" data-details-stack data-j3-drill={nav.dir ?? "forward"}>
        <section data-workspace-tray className="flex flex-col">
          <div data-workspace-rows>
            <div data-thread-details-block>
              <button
                type="button"
                onClick={() => go("root", "back")}
                className={cn(
                  THREAD_DETAILS_PANEL_ROW_CLASS,
                  "flex cursor-pointer items-center gap-2",
                )}
              >
                <ArrowLeftIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                <span className={cn("truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>Delegation</span>
              </button>
            </div>
          </div>

          {/* Effort: propensity to spawn subagents (independent of max subagents) */}
          <div data-workspace-rows>
            <div data-thread-details-block>
              <div className="flex items-center justify-between px-2.5 pt-1 pb-1.5">
                <span className="text-xs font-medium text-muted-foreground">Effort</span>
                <span className="text-2xs text-muted-foreground/75">Spawn propensity</span>
              </div>
              <div className="grid grid-cols-4 gap-1 px-1 pb-1">
                {EFFORT_PRESETS.map((entry) => {
                  const active = effort === entry.id;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setEffort(entry.id)}
                      className={cn(
                        "flex cursor-pointer flex-col items-center gap-1 rounded-lg border border-transparent px-1 py-2 text-center transition-colors outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.08]",
                        active &&
                          "border-border/70 bg-black/[0.05] text-foreground dark:bg-white/[0.09]",
                      )}
                    >
                      <entry.icon
                        aria-hidden
                        className={cn(
                          "size-3.5",
                          active ? "text-foreground" : "text-muted-foreground",
                        )}
                      />
                      <span className="text-2xs leading-none font-medium">{entry.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Max subagents (completely independent ceiling) + Subagent models */}
          {effort === "solo" ? null : (
            <div data-workspace-rows>
              <div data-thread-details-block>
                <div
                  className={cn(
                    "flex h-8 min-w-0 items-center gap-2",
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
                    Max subagents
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
                      value={maxSubagents}
                      aria-label="Max subagents"
                      onChange={(event) =>
                        savePolicy({ ...policy, maxParallel: Number(event.currentTarget.value) })
                      }
                      className="absolute inset-0 size-full cursor-pointer opacity-0"
                    />
                  </div>
                  <span className="w-5 shrink-0 text-right text-xs font-medium text-muted-foreground tabular-nums">
                    {maxSubagents}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => go("models", "forward")}
                  className={cn(
                    THREAD_DETAILS_PANEL_ROW_CLASS,
                    "flex cursor-pointer items-center justify-between",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <LayersIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                    <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>Subagent models</span>
                  </span>
                  <span className="ms-auto flex min-w-0 items-center gap-1 text-xs font-normal text-muted-foreground">
                    <span className="max-w-24 truncate">{modelSummary}</span>
                    <ChevronRightIcon aria-hidden className={THREAD_DETAILS_PANEL_CHEVRON_CLASS} />
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* Collapsible "More" section for Checkout / New threads / Review */}
          {effort === "solo" ? null : (
            <div data-workspace-rows>
              <div data-thread-details-block>
                <button
                  type="button"
                  aria-expanded={moreOpen}
                  onClick={() => setMoreOpen((open) => !open)}
                  className={cn(
                    THREAD_DETAILS_PANEL_ROW_CLASS,
                    "flex cursor-pointer items-center justify-between text-muted-foreground",
                  )}
                >
                  <span className="text-xs font-medium">More options</span>
                  {moreOpen ? (
                    <ChevronDownIcon aria-hidden className={THREAD_DETAILS_PANEL_CHEVRON_CLASS} />
                  ) : (
                    <ChevronRightIcon aria-hidden className={THREAD_DETAILS_PANEL_CHEVRON_CLASS} />
                  )}
                </button>
                {moreOpen ? (
                  <div className="flex flex-col gap-0.5 pt-0.5">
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
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </section>
      </div>
    );
  }

  if (nav.view === "routines") {
    const openGraphView = () => {
      useRightPanelStore.getState().openJ3Plugin(threadRef, "graphs");
    };
    const createSimpleRoutine = async () => {
      setBusyGraphId("new");
      try {
        await runJ3("Could not create routine", () =>
          j3Api.createGraph({
            agentId: threadId,
            name: `${bot ? `@${bot.name}` : (thread?.title ?? "Agent")} routine`,
            description: "Scheduled trigger -> agent routine",
            enabled: true,
            kind: "routine",
            nodes: [
              {
                id: "trigger",
                kind: "trigger",
                label: "Daily 09:00",
                config: { triggerKind: "cron", cron: "0 9 * * *", timezone: "America/Recife" },
              },
              {
                id: "agent",
                kind: "agent",
                label: bot ? `@${bot.name}` : "Run agent",
                config: {
                  agentId: threadId,
                  promptTemplate: "Run your scheduled check and summarize any updates.",
                },
              },
            ],
            edges: [{ id: "e1", from: "trigger", to: "agent" }],
          }),
        );
        await graphsQuery.reload();
      } finally {
        setBusyGraphId(null);
      }
    };
    return (
      <div className="flex flex-col" data-details-stack data-j3-drill="forward">
        <section data-workspace-tray className="flex flex-col">
          <div data-workspace-rows>
            <div data-thread-details-block>
              <button
                type="button"
                onClick={() => go("root", "back")}
                className={cn(
                  THREAD_DETAILS_PANEL_ROW_CLASS,
                  "flex cursor-pointer items-center gap-2 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
                )}
              >
                <ArrowLeftIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>Routines &amp; graphs</span>
              </button>
            </div>
          </div>

          <div data-workspace-rows>
            <div data-thread-details-block>
              <div
                className={cn(
                  "flex items-center gap-1.5 py-1.5",
                  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
                )}
              >
                <Button size="xs" variant="outline" className="flex-1" onClick={openGraphView}>
                  <GitBranchIcon className="size-3.5" />
                  Open graph view
                </Button>
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={busyGraphId === "new"}
                  onClick={() => void createSimpleRoutine()}
                >
                  <PlusIcon className="size-3.5" />
                  Add
                </Button>
              </div>
            </div>
          </div>

          <div data-workspace-rows>
            <div data-thread-details-block>
              {agentGraphs.length === 0 && boundTasks.length === 0 ? (
                <div
                  className={cn(
                    "py-2 text-xs text-muted-foreground/80",
                    THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
                  )}
                >
                  No routines attached yet. Add one here or open the full graph view.
                </div>
              ) : (
                <div className="flex flex-col gap-0.5 py-0.5">
                  {agentGraphs.map((graph) => (
                    <div
                      key={graph.id}
                      className={cn(
                        "flex min-h-9 items-center justify-between gap-2 rounded-lg py-1 transition-colors hover:bg-black/[0.035] dark:hover:bg-white/[0.08]",
                        THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
                      )}
                    >
                      <button
                        type="button"
                        onClick={openGraphView}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
                      >
                        <GitBranchIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                        <div className="min-w-0">
                          <div className="truncate text-inbox-title font-medium text-foreground/85">
                            {graph.name}
                          </div>
                          <div className="truncate text-2xs text-muted-foreground">
                            {graph.nodes.length} nodes · {graph.kind}
                          </div>
                        </div>
                      </button>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label={`Run ${graph.name} now`}
                          disabled={busyGraphId === graph.id}
                          onClick={() => {
                            setBusyGraphId(graph.id);
                            void runJ3("Could not run graph", () =>
                              j3Api.runGraph(graph.id, { triggerKind: "manual" }),
                            ).finally(() => setBusyGraphId(null));
                          }}
                        >
                          <PlayIcon className="size-3.5" />
                        </Button>
                        <Switch
                          checked={graph.enabled}
                          disabled={busyGraphId === graph.id}
                          onCheckedChange={(checked) => {
                            setBusyGraphId(graph.id);
                            void runJ3("Could not toggle routine", () =>
                              j3Api.updateGraph({ id: graph.id, enabled: checked }),
                            )
                              .then(() => graphsQuery.reload())
                              .finally(() => setBusyGraphId(null));
                          }}
                        />
                      </div>
                    </div>
                  ))}
                  {boundTasks.map((task) => (
                    <div
                      key={task.id}
                      className={cn(
                        "flex min-h-9 items-center justify-between gap-2 rounded-lg py-1 transition-colors hover:bg-black/[0.035] dark:hover:bg-white/[0.08]",
                        THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <CalendarClockIcon
                          aria-hidden
                          className={THREAD_DETAILS_PANEL_ICON_CLASS}
                        />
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
            </div>
          </div>
        </section>
      </div>
    );
  }

  // Root Agent Config view — exact same stacked tray structure as ThreadDetailsPanel.
  return (
    <div className="flex flex-col" data-details-stack data-j3-drill={nav.dir ?? undefined}>
      <section data-workspace-tray className="flex flex-col">
        {/* Tray 1: Identity & instructions */}
        <div data-workspace-rows>
          <div data-thread-details-block>
            <div
              className={cn(
                "flex h-8 min-w-0 items-center justify-between gap-2 overflow-hidden",
                THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
              )}
            >
              <span className="flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden">
                <RobotIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                <span className="min-w-0 flex-1 truncate text-inbox-title font-medium text-foreground/90">
                  {bot ? `@${bot.name}` : (thread?.title ?? "Chat")}
                </span>
              </span>
              {roleBadge ? (
                <span className="shrink-0 text-xs text-muted-foreground">{roleBadge}</span>
              ) : !bot ? (
                <button
                  type="button"
                  onClick={promotePersistent}
                  className={cn(
                    "inline-flex shrink-0 cursor-pointer items-center",
                    THREAD_DETAILS_PANEL_META_ACTION_CLASS,
                  )}
                >
                  Make persistent
                </button>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => go("instructions", "forward")}
              className={cn(
                THREAD_DETAILS_PANEL_ROW_CLASS,
                "flex cursor-pointer items-center justify-between outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
              )}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <FileTextIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>Instructions</span>
              </span>
              <span className="ms-auto flex min-w-0 items-center gap-1 text-xs font-normal text-muted-foreground">
                <span className="max-w-24 truncate">{instructionsPreview}</span>
                <ChevronRightIcon aria-hidden className={THREAD_DETAILS_PANEL_CHEVRON_CLASS} />
              </span>
            </button>
          </div>
        </div>

        {/* Tray 2: Permissions, Delegation, DM delivery & Notifications */}
        <div data-workspace-rows>
          <div data-thread-details-block>
            <button
              type="button"
              onClick={() => go("permissions", "forward")}
              className={cn(
                THREAD_DETAILS_PANEL_ROW_CLASS,
                "flex cursor-pointer items-center justify-between outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
              )}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <ShieldCheckIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                <span className={cn("truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
                  Permissions
                </span>
              </span>
              <span className="ms-auto flex shrink-0 items-center gap-1 text-xs font-normal text-muted-foreground">
                <span>{permissionSummaryLabel(permissions)}</span>
                <ChevronRightIcon aria-hidden className={THREAD_DETAILS_PANEL_CHEVRON_CLASS} />
              </span>
            </button>
            <button
              type="button"
              onClick={() => go("swarm", "forward")}
              className={cn(
                THREAD_DETAILS_PANEL_ROW_CLASS,
                "flex cursor-pointer items-center justify-between outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
              )}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <UsersIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                <span className={cn("truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>Delegation</span>
              </span>
              <span className="ms-auto flex shrink-0 items-center gap-1 text-xs font-normal text-muted-foreground tabular-nums">
                <span>{swarmSummary}</span>
                <ChevronRightIcon aria-hidden className={THREAD_DETAILS_PANEL_CHEVRON_CLASS} />
              </span>
            </button>
            <div
              className={cn(
                "flex h-8 min-w-0 items-center justify-between gap-2",
                THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
              )}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <ClockIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                <span
                  className={cn(
                    "truncate text-inbox-title font-medium text-foreground/80",
                    THREAD_DETAILS_PANEL_LABEL_CLASS,
                  )}
                >
                  DM delivery
                </span>
              </span>
              <div
                role="radiogroup"
                aria-label="DM delivery mode"
                className="relative grid shrink-0 grid-cols-2 items-center rounded-md bg-foreground/[0.06] p-0.5 ring-1 ring-inset ring-foreground/[0.07]"
              >
                <span
                  aria-hidden
                  className={cn(
                    "pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 w-[calc(50%-2px)] rounded-sm bg-background/95 shadow-xs ring-1 ring-foreground/[0.08] transition-transform duration-150 ease-out motion-reduce:transition-none",
                    dmDelivery === "buffer" && "translate-x-full",
                  )}
                />
                <SharedTooltipTrigger
                  side="top"
                  label="Agent replies as soon as you send"
                  render={
                    <button
                      type="button"
                      role="radio"
                      aria-checked={dmDelivery === "wake"}
                      onClick={() => setDmDelivery("wake")}
                      className={cn(
                        "relative z-10 flex h-5 cursor-pointer items-center justify-center rounded-sm px-2 text-2xs font-medium outline-none transition-colors focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
                        dmDelivery === "wake"
                          ? "text-foreground"
                          : "text-muted-foreground hover:text-foreground/85",
                      )}
                    >
                      Wake
                    </button>
                  }
                />
                <SharedTooltipTrigger
                  side="top"
                  label="Queue notes quietly until you wake or @ping"
                  render={
                    <button
                      type="button"
                      role="radio"
                      aria-checked={dmDelivery === "buffer"}
                      onClick={() => setDmDelivery("buffer")}
                      className={cn(
                        "relative z-10 flex h-5 cursor-pointer items-center justify-center rounded-sm px-2 text-2xs font-medium outline-none transition-colors focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
                        dmDelivery === "buffer"
                          ? "text-foreground"
                          : "text-muted-foreground hover:text-foreground/85",
                      )}
                    >
                      Buffer
                    </button>
                  }
                />
              </div>
            </div>
            <label
              className={cn(
                "flex h-8 min-w-0 cursor-pointer items-center justify-between gap-2 rounded-lg transition-colors hover:bg-black/[0.035] dark:hover:bg-white/[0.08]",
                THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
              )}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                {muted ? (
                  <VolumeXIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                ) : (
                  <Volume2Icon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                )}
                <span
                  className={cn(
                    "truncate text-inbox-title font-medium text-foreground/80",
                    THREAD_DETAILS_PANEL_LABEL_CLASS,
                  )}
                >
                  Notifications
                </span>
              </span>
              <Switch
                size="sm"
                checked={!muted}
                aria-label="DM notifications"
                onCheckedChange={(checked) => setMuted(!checked)}
              />
            </label>
            {browserProfiles.length > 0 ? (
              <div
                className={cn(
                  "flex h-8 min-w-0 items-center justify-between gap-2 rounded-lg",
                  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
                )}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Globe2 aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                  <span
                    className={cn(
                      "truncate text-inbox-title font-medium text-foreground/80",
                      THREAD_DETAILS_PANEL_LABEL_CLASS,
                    )}
                  >
                    Browser profile
                  </span>
                </span>
                <select
                  aria-label="Default browser profile"
                  value={boundBrowserProfileId ?? ""}
                  onChange={(event) => setBrowserProfileId(event.target.value || null)}
                  className="h-6 max-w-32 cursor-pointer rounded-md border border-border/60 bg-background/80 px-1.5 text-2xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <option value="">Default</option>
                  {browserProfiles.map((profile) => (
                    <option key={profile.id} value={profile.id}>
                      {profile.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </div>
        </div>

        {/* Tray 3: Memory (OptMem) */}
        <div data-workspace-rows>
          <div data-thread-details-block>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => useRightPanelStore.getState().openJ3Plugin(threadRef, "memory")}
                className={cn(
                  THREAD_DETAILS_PANEL_ROW_CLASS,
                  "flex flex-1 cursor-pointer items-center justify-between outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
                )}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <BrainIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                  <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>Memory</span>
                </span>
                <span className="ms-auto shrink-0 text-xs font-normal text-muted-foreground tabular-nums">
                  {memoryLeafCount} {memoryLeafCount === 1 ? "note" : "notes"}
                </span>
              </button>
              <button
                type="button"
                disabled={napping}
                onClick={() => void triggerNap()}
                className={cn(
                  "inline-flex shrink-0 cursor-pointer items-center disabled:opacity-40",
                  THREAD_DETAILS_PANEL_META_ACTION_CLASS,
                )}
              >
                {napping ? "..." : "Nap"}
              </button>
            </div>
          </div>
        </div>

        {/* Tray 4: Media & shared (substitutes the old top ShelfBar) */}
        <div data-workspace-rows>
          <div data-thread-details-block>
            <SharedMediaSummaryRows
              channelId={channelId}
              panelRef={threadRef}
              onOpenAll={() => go("media", "forward")}
            />
          </div>
        </div>

        {/* Tray 5: Routines & graphs submenu */}
        <div data-workspace-rows data-thread-automations-panel="">
          <div data-thread-details-block>
            <button
              type="button"
              onClick={() => go("routines", "forward")}
              className={cn(
                THREAD_DETAILS_PANEL_ROW_CLASS,
                "flex cursor-pointer items-center justify-between outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
              )}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <GitBranchIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>Routines &amp; graphs</span>
              </span>
              <span className="ms-auto flex items-center gap-1 text-xs font-normal text-muted-foreground tabular-nums">
                <span>
                  {agentGraphs.length + boundTasks.length === 0
                    ? "None"
                    : `${agentGraphs.length + boundTasks.length}`}
                </span>
                <ChevronRightIcon aria-hidden className={THREAD_DETAILS_PANEL_CHEVRON_CLASS} />
              </span>
            </button>
          </div>
        </div>
      </section>
    </div>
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
            {value === props.value ? <CheckIcon className="size-3.5 text-foreground" /> : null}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}
