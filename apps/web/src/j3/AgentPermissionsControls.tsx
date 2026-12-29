/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import {
  DEFAULT_J3_AGENT_PERMISSIONS,
  DEFAULT_J3_DELEGATION_POLICY,
  type J3AgentPermissions,
  type J3DelegationPolicy,
  type J3DmDeliveryMode,
  type J3GlobalMemoryPermission,
  type J3PermissionDecision,
  type J3SwarmEffort,
} from "@t3tools/contracts";
import {
  BrainIcon,
  FileTextIcon,
  GitForkIcon,
  GlobeIcon,
  RobotIcon,
  ShieldCheckIcon,
  TerminalIcon,
  UsersIcon,
} from "~/classicIcons";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";
import { j3Api } from "./j3Api";
import { runJ3, useJ3Workspace } from "./j3Store";

export interface PermissionPreset {
  readonly id: "readonly" | "standard" | "lead" | "full";
  readonly label: string;
  readonly hint: string;
  readonly permissions: J3AgentPermissions;
}

export const PERMISSION_PRESETS: ReadonlyArray<PermissionPreset> = [
  {
    id: "readonly",
    label: "Read-only",
    hint: "Inspect workspace and global memory without writing or spawning",
    permissions: {
      files: "deny",
      shell: "deny",
      spawnSubagents: "deny",
      siblingThreads: "deny",
      modifyOtherAgents: "deny",
      manageRoomsAndSharing: "deny",
      globalMemory: "read",
      globalConfig: "deny",
    },
  },
  {
    id: "standard",
    label: "Standard",
    hint: "Allow workspace, delegation, and agent/room actions; ask for global scope",
    permissions: DEFAULT_J3_AGENT_PERMISSIONS,
  },
  {
    id: "lead",
    label: "Lead",
    hint: "Standard plus autonomous sibling threads and global memory writes",
    permissions: {
      files: "allow",
      shell: "allow",
      spawnSubagents: "allow",
      siblingThreads: "allow",
      modifyOtherAgents: "allow",
      manageRoomsAndSharing: "allow",
      globalMemory: "allow",
      globalConfig: "ask",
    },
  },
  {
    id: "full",
    label: "Full",
    hint: "Allow all workspace, delegation, cross-agent, and global actions",
    permissions: {
      files: "allow",
      shell: "allow",
      spawnSubagents: "allow",
      siblingThreads: "allow",
      modifyOtherAgents: "allow",
      manageRoomsAndSharing: "allow",
      globalMemory: "allow",
      globalConfig: "allow",
    },
  },
];

export function permissionsEqual(a: J3AgentPermissions, b: J3AgentPermissions): boolean {
  return (
    a.files === b.files &&
    a.shell === b.shell &&
    a.spawnSubagents === b.spawnSubagents &&
    a.siblingThreads === b.siblingThreads &&
    a.modifyOtherAgents === b.modifyOtherAgents &&
    a.manageRoomsAndSharing === b.manageRoomsAndSharing &&
    a.globalMemory === b.globalMemory &&
    a.globalConfig === b.globalConfig
  );
}

export function matchingPresetId(
  permissions: J3AgentPermissions,
): PermissionPreset["id"] | "custom" {
  const match = PERMISSION_PRESETS.find((preset) =>
    permissionsEqual(preset.permissions, permissions),
  );
  return match ? match.id : "custom";
}

export function permissionSummaryLabel(permissions: J3AgentPermissions): string {
  const id = matchingPresetId(permissions);
  if (id === "custom") return "Custom";
  return PERMISSION_PRESETS.find((preset) => preset.id === id)?.label ?? "Standard";
}

const DECISION_OPTIONS: ReadonlyArray<readonly [J3PermissionDecision, string]> = [
  ["deny", "Deny"],
  ["ask", "Ask"],
  ["allow", "Allow"],
];

const GLOBAL_MEMORY_OPTIONS: ReadonlyArray<readonly [J3GlobalMemoryPermission, string]> = [
  ["deny", "Off"],
  ["read", "Read"],
  ["ask", "Ask"],
  ["allow", "Allow"],
];

function SegmentedPermissionControl<Value extends string>(props: {
  readonly label: string;
  readonly value: Value;
  readonly options: ReadonlyArray<readonly [Value, string]>;
  readonly onChange: (value: Value) => void;
  readonly compact?: boolean;
}) {
  const count = props.options.length;
  const activeIdx = Math.max(
    0,
    props.options.findIndex(([v]) => v === props.value),
  );
  return (
    <div
      role="radiogroup"
      aria-label={props.label}
      style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}
      className="relative grid shrink-0 items-center rounded-md bg-foreground/[0.06] p-0.5 ring-1 ring-inset ring-foreground/[0.07]"
    >
      <span
        aria-hidden
        style={{
          width: `calc(${100 / count}% - 2px)`,
          transform: `translateX(${activeIdx * 100}%)`,
        }}
        className="pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 rounded-sm bg-background/95 shadow-xs ring-1 ring-foreground/[0.08] transition-transform duration-150 ease-out motion-reduce:transition-none"
      />
      {props.options.map(([val, text]) => {
        const active = val === props.value;
        return (
          <button
            key={val}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => props.onChange(val)}
            className={cn(
              "relative z-10 flex cursor-pointer items-center justify-center rounded-sm font-medium outline-none transition-colors focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
              props.compact ? "h-5 px-1.5 text-2xs" : "h-6 px-2.5 text-xs",
              active ? "text-foreground" : "text-muted-foreground hover:text-foreground/85",
            )}
          >
            {text}
          </button>
        );
      })}
    </div>
  );
}

interface PermissionRowDef {
  readonly key: keyof J3AgentPermissions;
  readonly icon: typeof FileTextIcon;
  readonly label: string;
  readonly hint: string;
}

const DOMAIN_GROUPS: ReadonlyArray<{
  readonly title: string;
  readonly rows: ReadonlyArray<PermissionRowDef>;
}> = [
  {
    title: "Workspace & tools",
    rows: [
      {
        key: "files",
        icon: FileTextIcon,
        label: "Edit files",
        hint: "Create, modify, or delete files in the project workspace",
      },
      {
        key: "shell",
        icon: TerminalIcon,
        label: "Run commands",
        hint: "Execute terminal commands and scripts",
      },
    ],
  },
  {
    title: "Delegation & swarm",
    rows: [
      {
        key: "spawnSubagents",
        icon: UsersIcon,
        label: "Subagents",
        hint: "Spawn subagents or subagent rooms to split up work",
      },
      {
        key: "siblingThreads",
        icon: GitForkIcon,
        label: "Sibling threads",
        hint: "Start top-level sibling threads alongside this chat",
      },
    ],
  },
  {
    title: "Other agents & rooms",
    rows: [
      {
        key: "modifyOtherAgents",
        icon: RobotIcon,
        label: "Edit other agents",
        hint: "Change another agent's model, instructions, or persistent state",
      },
      {
        key: "manageRoomsAndSharing",
        icon: ShieldCheckIcon,
        label: "Rooms & sharing",
        hint: "Create, move, or delete rooms and share artifacts to other agents",
      },
    ],
  },
  {
    title: "Global scope",
    rows: [
      {
        key: "globalMemory",
        icon: BrainIcon,
        label: "Global memory",
        hint: "Read or write shared cross-agent OptMem notes (mem_global)",
      },
      {
        key: "globalConfig",
        icon: GlobeIcon,
        label: "Global skills & defaults",
        hint: "Modify global skills, routines, or workspace-wide defaults",
      },
    ],
  },
];

export function AgentPermissionsMatrix(props: {
  readonly permissions: J3AgentPermissions;
  readonly onChange: (next: J3AgentPermissions) => void;
  readonly compact?: boolean;
}) {
  const { permissions, onChange, compact = false } = props;
  const activePreset = matchingPresetId(permissions);

  const updateKey = <K extends keyof J3AgentPermissions>(key: K, value: J3AgentPermissions[K]) => {
    if (permissions[key] === value) return;
    onChange({ ...permissions, [key]: value });
  };

  return (
    <div className="flex flex-col gap-3">
      {/* Quick presets */}
      <div className={cn("grid grid-cols-4 gap-1", compact ? "px-1" : "")}>
        {PERMISSION_PRESETS.map((preset) => {
          const active = activePreset === preset.id;
          return (
            <SharedTooltipTrigger
              key={preset.id}
              side="top"
              label={preset.hint}
              render={
                <button
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChange(preset.permissions)}
                  className={cn(
                    "flex h-7 cursor-pointer items-center justify-center rounded-lg text-2xs font-medium outline-none transition-colors focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
                    active
                      ? "bg-foreground/[0.11] text-foreground ring-1 ring-inset ring-foreground/[0.12]"
                      : "bg-foreground/[0.035] text-muted-foreground hover:bg-foreground/[0.07] hover:text-foreground",
                  )}
                >
                  {preset.label}
                </button>
              }
            />
          );
        })}
      </div>

      {/* Grouped permission domains */}
      <div className="flex flex-col gap-2.5">
        {DOMAIN_GROUPS.map((group) => (
          <div key={group.title} className="flex flex-col gap-1">
            <div
              className={cn(
                "text-2xs font-medium text-muted-foreground",
                compact ? "px-2" : "px-0.5",
              )}
            >
              {group.title}
            </div>
            <div className="flex flex-col gap-0.5">
              {group.rows.map((row) => {
                const Icon = row.icon;
                return (
                  <div
                    key={row.key}
                    className={cn(
                      "flex min-h-8 items-center justify-between gap-2 rounded-lg",
                      compact ? "px-2" : "px-0.5 py-0.5",
                    )}
                  >
                    <SharedTooltipTrigger
                      side="top"
                      label={row.hint}
                      render={
                        <span className="flex min-w-0 items-center gap-2">
                          <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                          <span
                            className={cn(
                              "truncate font-medium text-foreground/85",
                              compact ? "text-xs" : "text-sm",
                            )}
                          >
                            {row.label}
                          </span>
                        </span>
                      }
                    />
                    {row.key === "globalMemory" ? (
                      <SegmentedPermissionControl<J3GlobalMemoryPermission>
                        label={row.label}
                        value={permissions.globalMemory}
                        options={GLOBAL_MEMORY_OPTIONS}
                        onChange={(value) => updateKey("globalMemory", value)}
                        compact={compact}
                      />
                    ) : (
                      <SegmentedPermissionControl<J3PermissionDecision>
                        label={row.label}
                        value={permissions[row.key] as J3PermissionDecision}
                        options={DECISION_OPTIONS}
                        onChange={(value) => updateKey(row.key, value)}
                        compact={compact}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

const SWARM_EFFORTS: ReadonlyArray<readonly [J3SwarmEffort, string]> = [
  ["solo", "Solo"],
  ["light", "Light"],
  ["balanced", "Balanced"],
  ["deep", "Deep"],
];

const DM_DELIVERY_OPTIONS: ReadonlyArray<readonly [J3DmDeliveryMode, string]> = [
  ["wake", "Wake"],
  ["buffer", "Buffer"],
];

const DEFAULT_DM_DELIVERY: J3DmDeliveryMode = DEFAULT_J3_DELEGATION_POLICY.dmDelivery ?? "wake";

/** Settings panel widget for customizing default agent permissions and swarm defaults globally. */
export function AgentPermissionDefaultsSettings() {
  const defaultPermissions = useJ3Workspace(
    (state) => state.workspace.defaultPermissions ?? DEFAULT_J3_AGENT_PERMISSIONS,
  );
  const defaultDelegation = useJ3Workspace(
    (state) => state.workspace.defaultDelegationPolicy ?? DEFAULT_J3_DELEGATION_POLICY,
  );

  const effort: J3SwarmEffort = defaultDelegation.swarmEffort ?? "balanced";
  const maxSubagents = Math.max(1, Math.min(12, defaultDelegation.maxParallel));
  const dmDelivery: J3DmDeliveryMode = defaultDelegation.dmDelivery ?? DEFAULT_DM_DELIVERY;
  const isFactoryDefault =
    permissionsEqual(defaultPermissions, DEFAULT_J3_AGENT_PERMISSIONS) &&
    effort === (DEFAULT_J3_DELEGATION_POLICY.swarmEffort ?? "balanced") &&
    maxSubagents === DEFAULT_J3_DELEGATION_POLICY.maxParallel &&
    dmDelivery === DEFAULT_DM_DELIVERY;

  const savePermissions = (nextPermissions: J3AgentPermissions) => {
    const nextDelegation: J3DelegationPolicy = {
      ...defaultDelegation,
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
    };
    void runJ3("Could not save default permissions", () =>
      j3Api.setDefaultAgentConfig({ permissions: nextPermissions, delegation: nextDelegation }),
    );
  };

  const saveDelegation = (patch: Partial<J3DelegationPolicy>) => {
    const nextDelegation: J3DelegationPolicy = {
      ...defaultDelegation,
      ...patch,
      permissions: defaultPermissions,
    };
    void runJ3("Could not save swarm defaults", () =>
      j3Api.setDefaultAgentConfig({ permissions: defaultPermissions, delegation: nextDelegation }),
    );
  };

  const resetToFactory = () => {
    void runJ3("Could not reset permission defaults", () =>
      j3Api.setDefaultAgentConfig({
        permissions: DEFAULT_J3_AGENT_PERMISSIONS,
        delegation: DEFAULT_J3_DELEGATION_POLICY,
      }),
    );
  };

  return (
    <div className="flex flex-col gap-4 rounded-xl border border-border/60 bg-card/40 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-medium text-foreground">Default agent permissions</div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Applied to every agent unless overridden in its Agent Config menu. Defaults allow
            workspace, delegation, and room actions while keeping global scope gated.
          </p>
        </div>
        {!isFactoryDefault ? (
          <Button size="xs" variant="ghost-muted" onClick={resetToFactory}>
            Reset defaults
          </Button>
        ) : null}
      </div>

      <AgentPermissionsMatrix permissions={defaultPermissions} onChange={savePermissions} />

      <div className="flex flex-col gap-3 border-t border-border/50 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-medium text-foreground/90">Default swarm effort</div>
            <div className="text-2xs text-muted-foreground">
              How readily agents choose to spin up subagents (separate from max count).
            </div>
          </div>
          <SegmentedPermissionControl<J3SwarmEffort>
            label="Default swarm effort"
            value={effort}
            options={SWARM_EFFORTS}
            onChange={(nextEffort) => saveDelegation({ swarmEffort: nextEffort })}
          />
        </div>
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="text-xs font-medium text-foreground/90">Default max subagents</div>
            <div className="text-2xs text-muted-foreground">
              Hard cap enforced server-side on concurrent delegated subagents.
            </div>
          </div>
          <div className="flex items-center gap-3">
            <input
              type="range"
              min={1}
              max={12}
              step={1}
              value={maxSubagents}
              aria-label="Default max subagents"
              onChange={(event) => saveDelegation({ maxParallel: Number(event.target.value) })}
              className="w-32 accent-primary"
            />
            <span className="w-5 text-right text-xs font-medium text-foreground tabular-nums">
              {maxSubagents}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-medium text-foreground/90">Default DM delivery</div>
            <div className="text-2xs text-muted-foreground">
              Whether direct messages wake an agent immediately or buffer until its next turn.
            </div>
          </div>
          <SegmentedPermissionControl<J3DmDeliveryMode>
            label="Default DM delivery"
            value={dmDelivery}
            options={DM_DELIVERY_OPTIONS}
            onChange={(nextDelivery) => saveDelegation({ dmDelivery: nextDelivery })}
          />
        </div>
      </div>
    </div>
  );
}
