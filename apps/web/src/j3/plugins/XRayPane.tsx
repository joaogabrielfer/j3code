/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import {
  deriveLatestContextWindowSnapshot,
  keptProviderTurns,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useLocale, useMessages } from "gt-react";
import type { ReactNode } from "react";

import {
  BookmarkIcon,
  RobotIcon,
  BrainIcon,
  GitForkIcon,
  ListTodoIcon,
  ScanIcon,
} from "~/classicIcons";
import { contextWindowSegments } from "~/components/chat/compaction.logic";
import { cn } from "~/lib/utils";
import { formatContextWindowTokens } from "~/lib/contextWindow";
import { useQuietThreadProjection, useQuietThreadVisibleTurnItems } from "~/state/entities";
import { DelegationPill } from "../DelegationPill";
import { j3Api } from "../j3Api";
import { memoryTreeOf, useJ3Workspace } from "../j3Store";
import { useJ3Query } from "../useJ3Query";
import type { J3PaneProps } from "./J3PluginSurface";
import { PaneBody, PaneEmpty, PaneHeader } from "./PaneParts";

/** What the model carries in this chat: the provider's own count, then what J3 keeps beside it. */
export function XRayPane(props: J3PaneProps & { readonly threadRef: ScopedThreadRef }) {
  const { channelId, threadRef, visible } = props;
  const messages = useMessages();
  const locale = useLocale();
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  const items = useQuietThreadVisibleTurnItems(threadRef);
  const isBot = useJ3Workspace((state) =>
    state.workspace.bots.some((bot) => bot.id === threadRef.threadId),
  );
  const stored = useJ3Query(
    `xray:${channelId}`,
    async () => {
      const [shelf, tasks, memory] = await Promise.all([
        j3Api.listWorkingSet(channelId),
        j3Api.listQueueTasks({ channelId }),
        j3Api.optMemWake(memoryTreeOf(channelId)),
      ]);
      return { shelf, tasks, memory };
    },
    { visible },
  );
  const providerThread = projection?.providerThreads.find(
    (thread) => thread.id === projection.thread.activeProviderThreadId,
  );
  const usage = deriveLatestContextWindowSnapshot(
    items ?? [],
    latestProviderTurnTokenUsage(
      projection ? keptProviderTurns(projection) : [],
      projection,
      providerThread,
    ),
    providerThread,
  );
  const segments = usage === null ? [] : contextWindowSegments(usage, messages);
  const openTasks = stored.data?.tasks.filter((task) => task.status !== "done").length ?? 0;
  const memoryTokens = Math.ceil((stored.data?.memory.formattedContext.length ?? 0) / 4);

  return (
    <>
      <PaneHeader>
        <span className="text-muted-foreground">What this chat carries</span>
      </PaneHeader>
      <PaneBody error={stored.error}>
        {usage === null ? (
          <PaneEmpty
            icon={<ScanIcon />}
            title="No context reported"
            description="This fills in once the agent reports how much of its context is in use."
          />
        ) : (
          <section className="mb-5">
            <p className="flex items-baseline gap-1.5">
              <span className="text-2xl font-semibold tabular-nums">
                {formatContextWindowTokens(usage.usedTokens, locale)}
              </span>
              <span className="text-sm text-muted-foreground">
                {usage.maxTokens == null
                  ? "tokens"
                  : `of ${formatContextWindowTokens(usage.maxTokens, locale)} tokens`}
              </span>
            </p>
            <div
              className="mt-3 flex h-2 gap-px overflow-hidden rounded-full bg-fill-hover"
              role="img"
              aria-label="Context use by kind"
            >
              {segments.map((segment) => (
                <span
                  key={segment.label}
                  className={segment.color}
                  style={{
                    width: `${(segment.tokens / (usage.maxTokens ?? usage.usedTokens)) * 100}%`,
                  }}
                />
              ))}
            </div>
            <ul className="mt-3 flex flex-col gap-1.5 text-xs">
              {segments.map((segment) => (
                <li key={segment.label} className="flex items-center gap-2">
                  <span className={cn("size-2 rounded-full", segment.color)} />
                  <span className="flex-1 text-muted-foreground">{segment.label}</span>
                  <span className="tabular-nums">
                    {formatContextWindowTokens(segment.tokens, locale)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section>
          <h3 className="flex h-7 items-center text-xs font-medium text-muted-foreground">
            Kept beside it
          </h3>
          <ul className="flex flex-col text-sm">
            <Row icon={<BookmarkIcon />} label="Shelf">
              {stored.data?.shelf.length ?? 0} parked
            </Row>
            <Row icon={<ListTodoIcon />} label="Queue">
              {openTasks} open
            </Row>
            <Row icon={<BrainIcon />} label="Memory">
              {stored.data?.memory.totalEntries ?? 0} notes, {memoryTokens} tokens on wake
            </Row>
            {projection === null ? null : (
              <Row icon={<GitForkIcon />} label="Delegation">
                <DelegationPill threadId={threadRef.threadId} />
              </Row>
            )}
            {isBot ? (
              <Row icon={<RobotIcon />} label="Persistent bot">
                Its role is repeated each turn
              </Row>
            ) : null}
          </ul>
        </section>
      </PaneBody>
    </>
  );
}

function Row(props: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <li className="flex min-h-9 items-center gap-2.5 [&>svg]:size-4 [&>svg]:text-muted-foreground">
      {props.icon}
      <span className="flex-1">{props.label}</span>
      <span className="text-xs text-muted-foreground tabular-nums">{props.children}</span>
    </li>
  );
}
