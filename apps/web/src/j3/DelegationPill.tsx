/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import {
  DEFAULT_J3_DELEGATION_POLICY,
  type J3DelegationPolicy,
  type J3IsolationDefault,
  type J3OversightStance,
  type J3SiblingPolicy,
} from "@t3tools/contracts";

import { FolderGit2Icon, GitForkIcon, UserIcon, UsersIcon } from "~/classicIcons";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";
import { j3Api } from "./j3Api";
import { parsePolicy, runJ3, useJ3Workspace } from "./j3Store";

const PRESETS = [
  {
    id: "solo",
    label: "Solo",
    detail: "Works alone",
    icon: UserIcon,
    policy: { ...DEFAULT_J3_DELEGATION_POLICY, mode: "off", maxParallel: 1, siblingPolicy: "off" },
  },
  {
    id: "team",
    label: "Team",
    detail: "Splits work, one checkout",
    icon: UsersIcon,
    policy: { ...DEFAULT_J3_DELEGATION_POLICY, isolation: "shared" },
  },
  {
    id: "worktrees",
    label: "Worktrees",
    detail: "A checkout per task",
    icon: FolderGit2Icon,
    policy: { ...DEFAULT_J3_DELEGATION_POLICY, isolation: "worktree", maxParallel: 3 },
  },
] as const satisfies ReadonlyArray<
  { readonly policy: J3DelegationPolicy } & Record<string, unknown>
>;

const presetOf = (policy: J3DelegationPolicy) =>
  policy.mode === "off" ? PRESETS[0] : policy.isolation === "worktree" ? PRESETS[2] : PRESETS[1];

/** How this chat may hand work to other agents. Without a choice the agent keeps its own habits. */
export function DelegationPill(props: { readonly threadId: string }) {
  const { threadId } = props;
  const policy = parsePolicy(
    useJ3Workspace(
      (state) => state.workspace.policies.find((entry) => entry.threadId === threadId)?.policyJson,
    ),
  );
  const preset = policy === null ? null : presetOf(policy);
  const Icon = preset?.icon ?? GitForkIcon;
  const save = (next: J3DelegationPolicy) =>
    void runJ3("Could not change delegation", () => j3Api.setThreadPolicy(threadId, next));

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            size="xs"
            variant="ghost-muted"
            aria-label="Delegation"
            data-j3-delegation=""
            className="[-webkit-app-region:no-drag]"
          />
        }
      >
        <Icon />
        <span className="tabular-nums">
          {preset === null || policy === null
            ? "Delegation"
            : policy.mode === "off"
              ? preset.label
              : `${preset.label} ${policy.maxParallel}`}
        </span>
      </PopoverTrigger>
      <PopoverPopup align="end" width="md" padding="compact">
        <div className="flex flex-col gap-3 py-1">
          <div className="grid grid-cols-3 gap-1.5">
            {PRESETS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                aria-pressed={preset?.id === entry.id}
                onClick={() => save(entry.policy)}
                className={cn(
                  "flex cursor-pointer flex-col items-start gap-1.5 rounded-lg p-2.5 text-left transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  preset?.id === entry.id && "bg-fill-active",
                )}
              >
                <entry.icon className="size-4 text-muted-foreground" />
                <span className="text-xs font-medium">{entry.label}</span>
                <span className="text-2xs leading-tight text-muted-foreground">{entry.detail}</span>
              </button>
            ))}
          </div>
          {policy === null ? (
            <p className="px-1 text-xs text-muted-foreground">
              No limits set. The agent decides when to hand work out.
            </p>
          ) : policy.mode === "off" ? null : (
            <div className="flex flex-col gap-1.5 px-1">
              <Choice
                label="At once"
                value={String(policy.maxParallel)}
                options={["1", "2", "3", "5", "8"].map((value) => [value, value])}
                onChange={(value) => save({ ...policy, maxParallel: Number(value) })}
              />
              <Choice<J3IsolationDefault>
                label="Checkout"
                value={policy.isolation}
                options={[
                  ["shared", "Shared"],
                  ["worktree", "Own"],
                  ["auto", "Agent picks"],
                ]}
                onChange={(isolation) => save({ ...policy, isolation })}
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
                  save({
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
                onChange={(oversight) => save({ ...policy, oversight })}
              />
            </div>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function Choice<Value extends string>(props: {
  readonly label: string;
  readonly value: Value;
  readonly options: ReadonlyArray<readonly [value: Value, label: string]>;
  readonly onChange: (value: Value) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-xs text-muted-foreground">{props.label}</span>
      <ToggleGroup
        aria-label={props.label}
        value={[props.value]}
        onValueChange={([next]) => {
          const option = props.options.find(([value]) => value === next);
          if (option) props.onChange(option[0]);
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
