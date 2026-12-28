/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import { DEFAULT_J3_DELEGATION_POLICY } from "@t3tools/contracts";
import { useState } from "react";
import { ClockIcon, SendIcon, XIcon } from "~/classicIcons";
import { RelativeTime } from "~/components/RelativeTime";
import { Button } from "~/components/ui/button";
import { j3Api } from "./j3Api";
import { parsePolicy, runJ3, useJ3Workspace } from "./j3Store";
import { useJ3Query } from "./useJ3Query";

/**
 * Compact bar shown above the DM composer when Buffer mode is active or buffered
 * messages are queued for this thread. Lets you queue notes quietly without waking
 * the agent and flush all of them at once when ready.
 */
export function DmBufferBar(props: { readonly threadId: string; readonly onFlushed?: () => void }) {
  const { threadId } = props;
  const rawPolicy = useJ3Workspace(
    (state) => state.workspace.policies.find((entry) => entry.threadId === threadId)?.policyJson,
  );
  const bufferCount = useJ3Workspace(
    (state) =>
      state.workspace.dmBufferCounts?.find((entry) => entry.threadId === threadId)?.count ?? 0,
  );
  const policy = parsePolicy(rawPolicy) ?? DEFAULT_J3_DELEGATION_POLICY;
  const isBufferMode = policy.dmDelivery === "buffer";
  const shouldShow = isBufferMode || bufferCount > 0;
  const [flushing, setFlushing] = useState(false);

  const itemsQuery = useJ3Query(
    `dm-buffer:${threadId}:${bufferCount}`,
    () => j3Api.listDmBuffer(threadId).catch(() => []),
    { visible: shouldShow },
  );
  const items = itemsQuery.data ?? [];

  if (!shouldShow) return null;

  const toggleMode = () => {
    void runJ3("Could not switch DM delivery mode", () =>
      j3Api.setThreadPolicy(threadId, {
        ...policy,
        dmDelivery: isBufferMode ? "wake" : "buffer",
      }),
    );
  };

  const removeItem = async (id: string) => {
    await runJ3("Could not remove buffered message", () => j3Api.deleteDmBufferItem(threadId, id));
    void itemsQuery.reload();
  };

  const flushNow = async () => {
    if (flushing || items.length === 0) return;
    setFlushing(true);
    try {
      await runJ3("Could not wake agent", () => j3Api.flushDmBuffer(threadId));
      void itemsQuery.reload();
      props.onFlushed?.();
    } finally {
      setFlushing(false);
    }
  };

  return (
    <div className="mb-1.5 flex flex-col gap-1.5 rounded-xl border border-border/60 bg-card/80 px-3 py-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-medium text-foreground/85">
          <ClockIcon aria-hidden className="size-3.5 text-muted-foreground" />
          {isBufferMode ? "Buffering messages quietly" : "Buffered messages"}
          {items.length > 0 ? (
            <span className="rounded-full bg-foreground/[0.08] px-1.5 py-px text-2xs text-foreground/80 tabular-nums">
              {items.length}
            </span>
          ) : null}
        </span>
        <div className="flex items-center gap-1">
          <Button size="xs" variant="ghost-muted" onClick={toggleMode}>
            {isBufferMode ? "Switch to wake" : "Keep buffering"}
          </Button>
          {items.length > 0 ? (
            <Button size="xs" disabled={flushing} onClick={() => void flushNow()}>
              <SendIcon className="size-3" />
              {flushing ? "Sending..." : "Wake & send"}
            </Button>
          ) : null}
        </div>
      </div>
      {items.length > 0 ? (
        <ul className="flex max-h-28 flex-col gap-1 overflow-y-auto border-t border-border/50 pt-1.5">
          {items.map((item) => (
            <li
              key={item.id}
              className="group/buf flex items-start justify-between gap-2 rounded-md px-1.5 py-0.5 text-muted-foreground hover:bg-foreground/[0.04]"
            >
              <span className="min-w-0 flex-1 break-words text-foreground/85">{item.body}</span>
              <span className="flex shrink-0 items-center gap-1 text-2xs tabular-nums">
                <RelativeTime timestamp={item.createdAt} />
                <button
                  type="button"
                  aria-label="Remove buffered message"
                  onClick={() => void removeItem(item.id)}
                  className="flex size-4 cursor-pointer items-center justify-center rounded opacity-0 transition-opacity hover:text-foreground group-hover/buf:opacity-100 focus-visible:opacity-100"
                >
                  <XIcon className="size-3" />
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-2xs text-muted-foreground">
          Messages you send stay queued here without waking the agent until you wake it or @ping it.
        </p>
      )}
    </div>
  );
}
