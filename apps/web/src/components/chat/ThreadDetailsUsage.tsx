import {
  AuthProvidersManageScope,
  type EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { type LimitPace, type LimitPoolMember } from "@t3tools/shared/usageLimits";
import { formatDuration, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import { groupBy } from "effect/Array";
import * as Schema from "effect/Schema";
import { msg, part, plural, useGT, useMessages } from "gt-react";
import {
  ChevronDownIcon,
  CalendarIcon,
  ClockIcon,
  GaugeIcon,
  Minimize2Icon,
  RotateCcwIcon,
  TrendingUpIcon,
  type LucideIcon,
} from "~/classicIcons";
import { useRef, useState, type ReactNode, type RefObject } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useClientSettings, usePrimarySettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useEnvironmentScope } from "../../state/session";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { providerClients } from "../settings/providerDriverMeta";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { UsageAccessDialog } from "../usage/UsageAccessDialog";
import { AccountChip, accountInitials } from "../usage/UsageLimitsPooled";
import { paceTickPercent } from "../usage/meterReadings";
import { readUsagePagePreferences, saveUsagePagePreferences } from "../usage/usagePagePreferences";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { contextWindowSegments, formatContextWindowCompactionMessage } from "./compaction.logic";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
  THREAD_DETAILS_PANEL_ROW_CLASS,
} from "./threadDetailsPanelStyles";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  limitReading,
  limitTone,
  poolSources,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
  type UsageTone,
} from "./ThreadDetailsUsage.logic";

const LegacyCollapsedLimitGroups = Schema.Array(Schema.String);
const isLegacyCollapsed = Schema.is(LegacyCollapsedLimitGroups);
const CollapsedLimitGroups = Schema.Union([
  LegacyCollapsedLimitGroups,
  Schema.Record(Schema.String, Schema.Boolean),
]);

const PACE_LABEL: Record<LimitPace, string> = {
  ahead: msg("Ahead of pace"),
  on: msg("On pace"),
  under: msg("Under pace"),
};

export interface ThreadDetailsUsageInput {
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly contextWindow: ContextWindowSnapshot | null;
}

export type { UsageTone };

function openUsageLimits() {
  saveUsagePagePreferences({ ...readUsagePagePreferences(), metric: "limits" });
}

export function ThreadDetailsUsage({
  environmentId,
  providerInstanceId,
  model,
  providers,
  sources,
}: Omit<ThreadDetailsUsageInput, "contextWindow"> & { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const limitsRef = useRef<HTMLDivElement>(null);
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const resolved = resolveThreadDetailsLimits(providerInstanceId, model, providers, sources, now);
  const quotas = resolveThreadHttpQuotas(providerInstanceId, sources);

  const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
  const limits = resolved?.kind === "instance" ? resolved.limits : undefined;
  const notice = limits && limitsNotice(limits, m);
  const windows =
    resolved?.kind === "pool" ? resolved.windows : notice ? [] : (limits?.windows ?? []);
  const rows = [
    ...windows.map((window) => ({
      key: `${window.kind}:${window.id}`,
      window,
      accountLabel: undefined,
      driver: "members" in window ? window.members[0]?.account.driver : provider?.driver,
    })),
    ...quotas.map((quota) => ({ ...quota, driver: provider?.driver })),
  ];
  const groups = Object.entries(
    groupBy(rows, ({ driver, accountLabel }) => JSON.stringify([driver, accountLabel])),
  ).map(([key, group]) => {
    const limits = group.map(({ key, window }) => ({
      key,
      reading: limitReading(window, now, showUsed),
    }));
    // Only native Claude windows use seven_day to distinguish the general allowance.
    const { driver, accountLabel } = group[0];
    const weeklyLimits = limits.filter(
      ({ reading }) =>
        reading.window.kind === "weekly" &&
        (accountLabel !== undefined ||
          driver !== "claudeAgent" ||
          reading.window.id === "seven_day"),
    );
    return { key, group, limits, weeklyLimits };
  });
  const [saved, setCollapsed] = useLocalStorage(
    `t3code:thread-details:collapsed-limits:${JSON.stringify([environmentId, providerInstanceId])}`,
    {},
    CollapsedLimitGroups,
  );
  function collapsedGroups(value: typeof saved) {
    if (!isLegacyCollapsed(value)) return value;
    // The old array implicitly marked every other visible group as open.
    return Object.fromEntries([
      ...groups.map(({ key }) => [key, false] as const),
      ...value.map((key) => [key, true] as const),
    ]);
  }
  const collapsed = collapsedGroups(saved);
  if (!resolved && quotas.length === 0) return null;

  return (
    <ThreadDetailsSection
      headingId="thread-details-usage-heading"
      title={gt`Usage limits`}
      showHeading={false}
      data-thread-details-compact-rows
    >
      <div
        ref={limitsRef}
        className="grid grid-cols-[auto_minmax(3rem,1fr)_auto] gap-x-3 gap-y-1 text-xs"
      >
        {limits?.needsUsageAccess && providerInstanceId !== null ? (
          <UsageAccessRow
            environmentId={environmentId}
            instanceId={providerInstanceId}
            providers={providers}
          />
        ) : notice && quotas.length === 0 ? (
          <UsageRow
            icon={ClockIcon}
            label={gt({ context: "usage limits row label" })`Limits`}
            fill={null}
            tone={null}
            value={gt`Unavailable`}
            description={[notice]}
            tooltip={<span className="text-foreground">{notice}</span>}
            opensUsage
          />
        ) : null}
        {groups.map(({ key, group, limits, weeklyLimits }) => {
          const { driver, accountLabel, window: first } = group[0];
          const pool = "members" in first ? first : null;
          const label =
            (driver === provider?.driver && !pool && provider?.displayName?.trim()) ||
            (driver ? (providerClients.get(driver)?.label ?? driver) : gt`Usage limits`);
          const count = pool?.columns.length ?? 1;
          const primaryWeekly = weeklyLimits[0] ?? null;
          const primarySession =
            limits.find(
              ({ reading }) =>
                reading.window.kind === "session" &&
                reading.window !== primaryWeekly?.reading.window,
            ) ??
            limits.find(({ reading }) => reading.window !== primaryWeekly?.reading.window) ??
            null;
          const primaryEntries = [primarySession, primaryWeekly].filter(
            (entry): entry is NonNullable<typeof entry> => entry !== null,
          );
          const primaryKeys = new Set(primaryEntries.map((entry) => entry.key));
          const extraLimits = limits.filter((entry) => !primaryKeys.has(entry.key));
          const open = !(collapsed[key] ?? true);
          const extraRows =
            extraLimits.length > 0 ? (
              <div className="col-span-3 flex min-w-0 flex-col">
                {extraLimits.flatMap(({ key: limitKey, reading }) => {
                  const { weeklyMembers } = reading;
                  const props = { anchor: limitsRef, now, showUsed, accountLabel };
                  if (!weeklyMembers) {
                    return <LimitRow key={limitKey} {...props} reading={reading} />;
                  }
                  return weeklyMembers.map((member) => (
                    <LimitRow
                      key={JSON.stringify([limitKey, member.account.key])}
                      {...props}
                      member={member}
                      reading={limitReading(member.window, now, showUsed)}
                    />
                  ));
                })}
              </div>
            ) : null;
          return (
            <div key={key} className="col-span-3 flex min-w-0 flex-col gap-0.5">
              <ProviderLimitsCard
                driver={driver}
                label={label}
                accountLabel={accountLabel}
                accountCount={count}
                bars={primaryEntries}
                anchor={limitsRef}
                now={now}
                showUsed={showUsed}
              />
              {extraRows ? (
                <Collapsible
                  open={open}
                  onOpenChange={(nextOpen) =>
                    setCollapsed((current) => ({ ...collapsedGroups(current), [key]: !nextOpen }))
                  }
                  className="min-w-0"
                >
                  <CollapsibleTrigger
                    render={<ThreadDetailsControl data-meter-row="" />}
                    className="group/limits"
                  >
                    <span className="truncate text-2xs text-muted-foreground">
                      {gt`More limits`}
                    </span>
                    <span className="ms-auto flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground tabular-nums">
                      <span>+{extraLimits.length}</span>
                      <ChevronDownIcon
                        aria-hidden
                        className={cn(
                          THREAD_DETAILS_PANEL_CHEVRON_CLASS,
                          "-rotate-90 transition-transform group-aria-expanded/limits:rotate-0 motion-reduce:transition-none rtl:group-aria-[expanded=false]/limits:rotate-90",
                        )}
                      />
                    </span>
                  </CollapsibleTrigger>
                  <CollapsiblePanel>{extraRows}</CollapsiblePanel>
                </Collapsible>
              ) : null}
            </div>
          );
        })}
      </div>
    </ThreadDetailsSection>
  );
}

/** Limits that need T3 to read the agent's sign-in, which the user has not allowed yet. */
function UsageAccessRow({
  environmentId,
  instanceId,
  providers,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly providers: readonly ServerProvider[];
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const canAnswer = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const provider = providers.find((entry) => entry.instanceId === instanceId);
  if (provider === undefined) return null;
  return (
    <>
      <div
        data-meter-row=""
        className={cn(THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS, "col-span-3 flex items-center")}
      >
        <LimitKindIcon weekly={false} />
        <span className="min-w-0 truncate">
          {gt({ context: "usage limits row label" })`Limits`}
        </span>
        <span className="ms-auto shrink-0">
          {canAnswer ? (
            <Button size="micro" variant="outline" onClick={() => setOpen(true)}>
              {gt({ context: "allow reading an agent's usage limits" })`Set up`}
            </Button>
          ) : (
            <span className="text-muted-foreground">{gt`Unavailable`}</span>
          )}
        </span>
      </div>
      {open ? (
        <UsageAccessDialog
          prompts={[
            {
              environmentId,
              environmentLabel: "",
              instanceId,
              driver: provider.driver,
            },
          ]}
          onOpenChange={setOpen}
        />
      ) : null}
    </>
  );
}

/** Context fills as tokens are used. Compact follows the composer's real provider command. */
export function ThreadDetailsContext({
  usage,
  onCompact,
  compactUnavailableReason,
}: {
  readonly usage: ContextWindowSnapshot | null;
  readonly onCompact?: (() => void) | undefined;
  /** Why compacting cannot start now; the button stays hoverable to say so. */
  readonly compactUnavailableReason?: string | null | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const [collapsed, setCollapsed] = useLocalStorage(
    "thread-details:collapsed:Context breakdown",
    true,
    Schema.Boolean,
  );
  const locale = useFormattingLocale();
  if (!usage) {
    return (
      <ThreadDetailsSection
        headingId="thread-details-context-heading"
        title={gt`Context window`}
        showHeading={false}
        data-thread-details-compact-rows
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <ThreadDetailsControl
                part="row"
                data-meter-row=""
                className="cursor-default"
                render={<span tabIndex={0} />}
              />
            }
          >
            <GaugeIcon className="size-4 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">{gt({
              context: "context window row label",
            })`Context`}</span>
            <span className="ms-auto shrink-0 text-muted-foreground">{gt({
              context: "context usage not reported",
            })`N/A`}</span>
          </TooltipTrigger>
          <TooltipPopup
            side="left"
            sideOffset={16}
          >{gt`The provider has not reported context usage.`}</TooltipPopup>
        </Tooltip>
      </ThreadDetailsSection>
    );
  }
  const { inputTokens = null, cachedInputTokens = null, outputTokens = null } = usage;
  const maxTokens = usage.maxTokens != null && usage.maxTokens > 0 ? usage.maxTokens : null;
  const used =
    maxTokens !== null && usage.usedPercentage !== null
      ? Math.max(0, Math.min(100, usage.usedPercentage))
      : null;
  const threshold = usage.autoCompactThreshold ?? null;
  const tick =
    maxTokens !== null && threshold !== null && threshold > 0 && threshold < maxTokens
      ? (threshold / maxTokens) * 100
      : null;
  const segments = contextWindowSegments(usage, m);
  const usedTokens = formatContextWindowTokens(usage.usedTokens, locale);
  const maxTokensFormatted =
    maxTokens !== null ? formatContextWindowTokens(maxTokens, locale) : null;
  const contextLabel =
    maxTokensFormatted !== null
      ? used !== null
        ? gt`Context: ${{ used: usedTokens }} / ${{ max: maxTokensFormatted }} tokens, ${{ percent: Math.round(used) }}% used`
        : gt`Context: ${{ used: usedTokens }} / ${{ max: maxTokensFormatted }} tokens used`
      : gt`Context: ${{ usedTokens }} tokens used`;
  return (
    <ThreadDetailsSection
      headingId="thread-details-context-heading"
      title={gt`Context window`}
      showHeading={false}
      data-thread-details-compact-rows
    >
      <Collapsible
        className="flex min-w-0 flex-col"
        open={!collapsed}
        onOpenChange={(open) => setCollapsed(!open)}
      >
        <div className="flex min-w-0 items-center gap-1">
          <Tooltip>
            <CollapsibleTrigger
              aria-label={contextLabel}
              render={
                <TooltipTrigger
                  render={
                    <ThreadDetailsControl part="row" data-meter-row="" className="min-w-0 flex-1" />
                  }
                />
              }
            >
              <GaugeIcon className="size-4 shrink-0" aria-hidden />
              <span className="min-w-0 truncate">
                {gt({ context: "context window row label" })`Context`}
              </span>
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                {used !== null ? (
                  <span className="relative min-w-6 flex-1">
                    <ContextWindowSegments
                      used={used}
                      usedTokens={usage.usedTokens}
                      segments={segments}
                    />
                    {tick !== null ? (
                      <span
                        aria-hidden
                        className="absolute top-1/2 h-[9px] w-px -translate-x-1/2 -translate-y-1/2 bg-foreground/75"
                        style={{ left: `clamp(0.5px, ${tick}%, calc(100% - 0.5px))` }}
                      />
                    ) : null}
                  </span>
                ) : null}
                <span
                  className={cn(
                    "shrink-0 text-end tabular-nums text-muted-foreground",
                    used !== null &&
                      used >= 80 &&
                      (used >= 90 ? "text-error-foreground" : "text-warning-foreground"),
                    used === null && "ms-auto",
                  )}
                >
                  {used !== null ? `${Math.round(used)}%` : usedTokens}
                </span>
              </span>
            </CollapsibleTrigger>
            <TooltipPopup side="left" sideOffset={12}>
              <div className="flex flex-col gap-0.5 text-muted-foreground">
                <span className="text-foreground">{contextLabel}</span>
                {maxTokens !== null ? (
                  <span>{gt`${{ used: usage.usedTokens.toLocaleString(locale) }} of ${{ max: maxTokens.toLocaleString(locale) }} tokens`}</span>
                ) : null}
                {threshold !== null && threshold > 0 ? (
                  <span>{formatContextWindowCompactionMessage(threshold, m, locale)}</span>
                ) : null}
                {inputTokens !== null ? (
                  <span>
                    {cachedInputTokens !== null && cachedInputTokens > 0
                      ? gt`Input: ${{ tokens: inputTokens.toLocaleString(locale) }}, ${{ cached: cachedInputTokens.toLocaleString(locale) }} cached`
                      : gt`Input: ${{ tokens: inputTokens.toLocaleString(locale) }}`}
                  </span>
                ) : null}
                {outputTokens !== null ? (
                  <span>{gt`Output: ${{ tokens: outputTokens.toLocaleString(locale) }}`}</span>
                ) : null}
              </div>
            </TooltipPopup>
          </Tooltip>
          {onCompact ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="secondary"
                    aria-label={gt`Compact context`}
                    aria-disabled={compactUnavailableReason ? true : undefined}
                    onClick={compactUnavailableReason ? undefined : onCompact}
                  />
                }
              >
                <Minimize2Icon className="size-[13px]" />
              </TooltipTrigger>
              <TooltipPopup side="top">
                {compactUnavailableReason ?? gt`Compact context`}
              </TooltipPopup>
            </Tooltip>
          ) : null}
        </div>
        <CollapsiblePanel>
          <div className="ps-2.5 pe-1">
            <dl className="text-xs">
              {(inputTokens !== null ||
                outputTokens !== null ||
                cachedInputTokens !== null ||
                usage.reasoningOutputTokens != null) &&
                segments.map((segment) => (
                  <div key={segment.label} className="flex h-8 items-center justify-between gap-2">
                    <dt className="flex min-w-0 items-center gap-2.5">
                      <span className="flex size-4 shrink-0 items-center justify-center">
                        <span aria-hidden className={cn("size-2 rounded-xs", segment.color)} />
                      </span>
                      <span className="truncate">{segment.label}</span>
                    </dt>
                    <dd className="shrink-0 text-xs tabular-nums text-muted-foreground">
                      {segment.tokens.toLocaleString(locale)}
                    </dd>
                  </div>
                ))}
              <div className="flex min-h-8 items-center justify-between gap-2">
                <dt className="flex min-w-0 items-center gap-2.5">
                  <span aria-hidden className="size-4 shrink-0" />
                  <span className="truncate">
                    {maxTokens !== null
                      ? gt({ context: "context window tokens" })`Used / max`
                      : gt({ context: "context window tokens" })`Used`}
                  </span>
                </dt>
                <dd className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {maxTokens !== null
                    ? gt`${{ used: usage.usedTokens.toLocaleString(locale) }} / ${{ max: maxTokens.toLocaleString(locale) }}`
                    : usage.usedTokens.toLocaleString(locale)}
                </dd>
              </div>
            </dl>
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </ThreadDetailsSection>
  );
}

function ContextWindowSegments({
  used,
  usedTokens,
  segments,
}: {
  readonly used: number;
  readonly usedTokens: number;
  readonly segments: ReturnType<typeof contextWindowSegments>;
}) {
  const gt = useGT();
  const largest = segments.reduce((max, segment) => Math.max(max, segment.tokens), 0);
  const largestIndex = segments.findIndex((segment) => segment.tokens === largest);
  const minSegmentWidth = 2;
  // When the entire used fill is tiny, scale gaps and minimums down together.
  const gap = `min(1px, calc(100% / ${segments.length * 2 - 1}))`;
  const available = `(100% - ${segments.length - 1} * ${gap})`;
  const minimum = `min(${minSegmentWidth}px, calc(${available} / ${segments.length}))`;
  return (
    <span
      className="block h-1 min-w-0 overflow-hidden rounded-full bg-black/10 dark:bg-white/[0.063] forced-colors:outline"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(used)}
      aria-label={gt`Context window usage`}
    >
      <span className="flex h-full overflow-hidden" style={{ width: `${used}%`, gap }}>
        {segments.map((segment, index) => (
          <span
            key={segment.label}
            className={cn("h-full min-w-0 basis-0 forced-colors:bg-[Highlight]", segment.color)}
            style={{
              minWidth: minimum,
              flexGrow: index === largestIndex ? 1 : 0,
              flexBasis:
                index === largestIndex
                  ? 0
                  : `max(${minimum}, calc(${available} * ${segment.tokens / Math.max(1, usedTokens)}))`,
            }}
          />
        ))}
      </span>
    </span>
  );
}

function LimitKindIcon({ weekly }: { readonly weekly: boolean }) {
  const Icon = weekly ? CalendarIcon : ClockIcon;
  return <Icon aria-hidden className="size-4 shrink-0 text-foreground/80" />;
}

function limitValueColor(tone: UsageTone) {
  return tone === "error"
    ? "text-error-foreground"
    : tone === "warning"
      ? "text-warning-foreground"
      : "text-foreground";
}

function providerBarAccent(driver: ServerProvider["driver"] | undefined, tone: UsageTone): string {
  if (tone === "error") return "var(--destructive)";
  if (tone === "warning") return "var(--warning)";
  switch (driver) {
    case "claudeAgent":
      return "#d97757";
    case "codex":
      return "#f59e0b";
    case "antigravity":
      return "#22c55e";
    case "opencode":
      return "#5b9bbd";
    case "pi":
      return "#4d9f8a";
    case "muse":
      return "#0866ff";
    default:
      return "var(--primary)";
  }
}

/** Compact top-right limits card: provider logo on the left + session & weekly progress bars on the right. */
function ProviderLimitsCard({
  driver,
  label,
  accountLabel,
  accountCount,
  bars,
  anchor,
  now,
  showUsed,
}: {
  readonly driver: ServerProvider["driver"] | undefined;
  readonly label: string;
  readonly accountLabel: string | undefined;
  readonly accountCount: number;
  readonly bars: readonly {
    readonly key: string;
    readonly reading: ReturnType<typeof limitReading>;
  }[];
  readonly anchor: RefObject<HTMLDivElement | null>;
  readonly now: number;
  readonly showUsed: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);

  const tooltipLines = bars.map(({ reading }) => {
    const resetsAt =
      "members" in reading.window ? reading.next?.member.window.resetsAt : reading.window.resetsAt;
    const resetAt = resetsAt ? Date.parse(resetsAt) : Number.NaN;
    const resetDuration = resetsAt && resetAt > now ? formatDuration(resetAt - now, m) : null;
    const resetTime =
      resetsAt && resetAt > now
        ? formatUpcomingTimestamp(resetsAt, timestampFormat, now, undefined, m)
        : null;
    return {
      id: `${reading.window.kind}:${reading.window.id}`,
      label: reading.window.label,
      value: showUsed
        ? gt`${{ used: reading.displayed }}% used`
        : gt`${{ left: reading.left }}% left`,
      pace:
        reading.pace && reading.timeLeft !== null
          ? `${m(PACE_LABEL[reading.pace])} · ${gt`${{ timeLeft: reading.timeLeft }}% of the window left`}`
          : null,
      reset: resetDuration
        ? gt`Resets in ${{ duration: resetDuration }}${resetTime ? ` · ${resetTime}` : ""}`
        : null,
    };
  });

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            to="/usage"
            onClick={openUsageLimits}
            className="group/limit-card flex items-center gap-2.5 rounded-lg px-2 py-1.5 outline-none transition-colors hover:bg-black/[0.04] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.06]"
          />
        }
      >
        <span
          aria-hidden
          className="flex size-7 shrink-0 items-center justify-center rounded-md bg-black/[0.04] dark:bg-white/[0.05]"
        >
          {driver ? (
            <ProviderInstanceIcon
              driverKind={driver}
              displayName={label}
              className="size-4"
              iconClassName="size-4"
            />
          ) : (
            <GaugeIcon className="size-4 text-foreground/80" />
          )}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          {bars.map(({ key, reading }) => {
            const resetsAt =
              "members" in reading.window
                ? reading.next?.member.window.resetsAt
                : reading.window.resetsAt;
            const resetAt = resetsAt ? Date.parse(resetsAt) : Number.NaN;
            const resetDuration =
              resetsAt && resetAt > now ? formatDuration(resetAt - now, m) : null;
            const pct = Math.max(0, Math.min(100, reading.displayed));
            const tick = paceTickPercent(reading, showUsed);
            const barColor = providerBarAccent(driver, reading.tone);
            return (
              <div key={key} className="flex min-w-0 flex-col gap-0.5">
                <div className="flex items-baseline justify-between gap-1.5 leading-none">
                  <span className="truncate text-2xs font-medium text-foreground/85 group-hover/limit-card:text-foreground">
                    {reading.window.label}
                  </span>
                  <span className="inline-flex shrink-0 items-baseline gap-1.5 tabular-nums">
                    {resetDuration ? (
                      <span className="text-3xs text-muted-foreground/80">{resetDuration}</span>
                    ) : null}
                    <span
                      className={cn(
                        "text-2xs font-medium",
                        limitValueColor(limitTone(reading.left, false)),
                      )}
                    >
                      {reading.displayed}%
                    </span>
                  </span>
                </div>
                <div className="relative h-1.5 w-full overflow-visible rounded-full bg-black/10 dark:bg-white/10">
                  {pct > 0 ? (
                    <span
                      className="block h-full rounded-full transition-[width] duration-300"
                      style={{ width: `max(${pct}%, 4px)`, backgroundColor: barColor }}
                    />
                  ) : null}
                  {tick !== null ? (
                    <span
                      aria-hidden
                      className="absolute -top-[1.5px] h-[9px] w-[1.5px] -translate-x-1/2 rounded-full bg-foreground/85"
                      style={{ left: `clamp(1px, ${tick}%, calc(100% - 1px))` }}
                    />
                  ) : null}
                </div>
              </div>
            );
          })}
          {accountLabel || accountCount > 1 ? (
            <span className="truncate text-3xs leading-none text-muted-foreground">
              {accountLabel ??
                m(
                  msg`${plural(
                    { count: accountCount },
                    {
                      one: part`${{ count: accountCount }} account`,
                      other: part`${{ count: accountCount }} accounts`,
                    },
                  )}`,
                )}
            </span>
          ) : null}
        </div>
      </TooltipTrigger>
      <TooltipPopup anchor={anchor} side="left" sideOffset={16}>
        <div className="flex flex-col gap-1 text-muted-foreground">
          <span className="font-medium text-foreground">{label}</span>
          {tooltipLines.map((line) => (
            <div key={line.id} className="flex flex-col">
              <span className="text-foreground">
                {line.label}: {line.value}
              </span>
              {line.pace ? <span>{line.pace}</span> : null}
              {line.reset ? <span>{line.reset}</span> : null}
            </div>
          ))}
          <span>{gt`Open usage`}</span>
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

function LimitRow({
  anchor,
  reading,
  member,
  now,
  accountLabel,
  showUsed,
}: {
  readonly anchor: RefObject<HTMLDivElement | null>;
  readonly reading: ReturnType<typeof limitReading>;
  readonly member?: LimitPoolMember;
  readonly now: number;
  readonly accountLabel: string | undefined;
  readonly showUsed: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const { window, pool, left, displayed, pace, timeLeft, next, ahead } = reading;
  const accounts = pool?.members.length ?? 1;
  const from = member ? poolSources({ members: [member] }) : pool && poolSources(pool);
  const name = member?.account.displayName ?? member?.account.email;
  const chip = name?.includes("@") ? name : null;
  const identity = chip ? gt`Account ${{ initials: accountInitials(chip) }}` : name;
  const sourceLabels = from
    ? [...from.hubs, ...(from.signedIn ? [gt`Signed-in accounts`] : [])]
    : [];
  const resetsAt = "members" in window ? next?.member.window.resetsAt : window.resetsAt;
  const resetAt = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  const reset =
    resetsAt && resetAt > now
      ? {
          duration: formatDuration(resetAt - now, m),
          time: formatUpcomingTimestamp(resetsAt, timestampFormat, now, undefined, m),
        }
      : null;
  const timing = [
    pace && timeLeft !== null
      ? `${m(PACE_LABEL[pace])} · ${gt`${{ timeLeft }}% of the window left`}`
      : null,
    reset
      ? accounts > 1 && next
        ? gt`+${{ percent: next.restoresPercent }}% in ${{ duration: reset.duration }} · ${{ time: reset.time }}`
        : gt`Resets in ${{ duration: reset.duration }} · ${{ time: reset.time }}`
      : null,
    sourceLabels.length > 0 ? gt`From ${{ sources: sourceLabels.join(", ") }}` : null,
  ].filter((detail) => detail !== null);
  const account = identity || accountLabel;
  const details = account ? [account, ...timing] : timing;
  const title = showUsed
    ? accounts > 1
      ? gt`${{ label: window.label }}: ${{ used: displayed }}% used across ${{ accounts }} accounts`
      : gt`${{ label: window.label }}: ${{ used: displayed }}% used`
    : accounts > 1
      ? gt`${{ label: window.label }}: ${{ left }}% left across ${{ accounts }} accounts`
      : gt`${{ label: window.label }}: ${{ left }}% left`;
  const ariaValue = showUsed ? gt`${{ used: displayed }}% used` : gt`${{ left }}% left`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            to="/usage"
            data-meter-row=""
            onClick={openUsageLimits}
            // A description is only read on focus, so NVDA browse mode would skip these details.
            aria-label={[
              accounts > 1 ? title : gt`${{ label: window.label }}: ${{ value: ariaValue }}`,
              ...timing,
              ...(account ? [account] : []),
            ].join(". ")}
            className={cn(
              THREAD_DETAILS_PANEL_ROW_CLASS,
              "@container/limit group/limit flex items-center border outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:bg-black/[0.06] data-popup-open:bg-black/[0.035] dark:active:bg-white/[0.12] dark:data-popup-open:bg-white/[0.08]",
            )}
          />
        }
      >
        <LimitKindIcon weekly={window.kind === "weekly"} />
        <span className="-me-1 flex min-w-0 items-center gap-1.5 text-foreground/80 group-hover/limit:text-foreground">
          <span className="truncate font-medium">{window.label}</span>
          {chip ? (
            <AccountChip email={chip} />
          ) : name ? (
            <span className="truncate">{name}</span>
          ) : null}
        </span>
        {reset && !member && accounts === 1 && window.label.length <= 9 ? (
          <span
            aria-hidden
            className="hidden shrink-0 items-center gap-1 text-2xs whitespace-nowrap text-muted-foreground/80 tabular-nums @min-[16rem]/limit:inline-flex"
          >
            <RotateCcwIcon className="size-2.5" />
            {reset.duration}
          </span>
        ) : null}
        <span className="ms-auto inline-flex shrink-0 items-baseline gap-1 whitespace-nowrap tabular-nums">
          {ahead ? (
            <TrendingUpIcon className="size-3 self-center text-warning-foreground" aria-hidden />
          ) : null}
          <span className={cn("font-medium", limitValueColor(limitTone(left, false)))}>
            {displayed}%
          </span>
          <span className="text-muted-foreground lowercase">
            {showUsed
              ? gt({ context: "consumed usage" })`Used`
              : gt({ context: "remaining usage" })`Left`}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipPopup anchor={anchor} side="left" sideOffset={16}>
        <div className="flex flex-col gap-0.5 text-muted-foreground">
          <span className="text-foreground">{title}</span>
          {details.map((detail) => (
            <span key={detail}>{detail}</span>
          ))}
          <span>{gt`Open usage`}</span>
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

/** One icon, label, optional hairline, and right-aligned value row, styled like the limit rows; the whole row opens the details tooltip. With `opensUsage` it links to the usage page. */
export function UsageRow({
  icon: Icon,
  label,
  fill,
  showBar = true,
  tone,
  tick = null,
  value,
  ariaValue = value,
  description = [],
  tooltip,
  muted = false,
  opensUsage = false,
}: {
  readonly icon?: LucideIcon;
  readonly label: string;
  /** Bar fill from 0 to 100. Null hides the bar and mutes the value. */
  readonly fill: number | null;
  /** False keeps the value color of a filled row without drawing the bar. */
  readonly showBar?: boolean;
  readonly tone: UsageTone;
  /** A marker on the bar, from 0 to 100. */
  readonly tick?: number | null;
  readonly value: string;
  readonly ariaValue?: string;
  /** Tooltip details a screen reader reads after the value, as part of the row's name. */
  readonly description?: readonly string[];
  readonly tooltip: ReactNode;
  readonly muted?: boolean;
  readonly opensUsage?: boolean;
}) {
  const gt = useGT();
  // A description is only read on focus, so NVDA browse mode would skip these details.
  const rowProps = {
    "data-meter-row": "",
    "aria-label": [gt`${{ label }}: ${{ value: ariaValue }}`, ...description].join(". "),
    className: cn(
      THREAD_DETAILS_PANEL_ROW_CLASS,
      "@container/usage group/usage col-span-3 flex items-center border outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-black/[0.035] dark:data-popup-open:bg-white/[0.08]",
      opensUsage
        ? "cursor-pointer active:bg-black/[0.06] dark:active:bg-white/[0.12]"
        : "cursor-default",
    ),
  };
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          opensUsage ? (
            <Link to="/usage" onClick={openUsageLimits} {...rowProps} />
          ) : (
            <div tabIndex={0} {...rowProps} />
          )
        }
      >
        {Icon ? <Icon aria-hidden className="size-4 shrink-0 text-foreground/80" /> : null}
        <span className="min-w-0 truncate font-medium text-foreground/80 group-hover/usage:text-foreground">
          {label}
        </span>
        {showBar && fill !== null ? (
          // A thin capacity hint next to the value; it drops out before it would squeeze the label.
          <span
            aria-hidden
            className="relative ms-auto hidden h-[3px] w-full max-w-16 min-w-6 rounded-full bg-muted-foreground/25 @min-[15rem]/usage:block dark:bg-muted-foreground/20 forced-colors:outline"
          >
            {fill > 0 ? (
              <span
                className={cn(
                  "absolute inset-y-0 left-0 rounded-full",
                  "forced-colors:bg-[Highlight]",
                  tone === "error"
                    ? "bg-error"
                    : tone === "warning"
                      ? "bg-warning"
                      : muted
                        ? "bg-muted-foreground/70"
                        : "bg-foreground/80",
                )}
                style={{ width: `max(${fill}%, 3px)` }}
              />
            ) : null}
            {tick !== null ? (
              <span
                aria-hidden
                className="absolute -top-[3px] h-[9px] w-px -translate-x-1/2 bg-foreground/75"
                style={{ left: `clamp(0.5px, ${tick}%, calc(100% - 0.5px))` }}
              />
            ) : null}
          </span>
        ) : null}
        <span
          className={cn(
            "ms-auto shrink-0 text-end font-medium whitespace-nowrap tabular-nums",
            showBar && fill !== null && "@min-[15rem]/usage:ms-0",
            tone === "error"
              ? "text-error-foreground"
              : tone === "warning"
                ? "text-warning-foreground"
                : fill === null
                  ? "text-muted-foreground"
                  : "text-foreground/80",
          )}
        >
          {value}
        </span>
      </TooltipTrigger>
      {/* Rows sit 8px inside the card; clear its edge instead of overlapping it. */}
      <TooltipPopup side="left" sideOffset={16}>
        <div className="flex flex-col gap-0.5">
          {tooltip}
          {opensUsage ? <span className="text-muted-foreground">{gt`Open usage`}</span> : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}
