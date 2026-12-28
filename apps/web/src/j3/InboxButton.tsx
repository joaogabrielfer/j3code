/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { CheckIcon, HistoryIcon } from "~/classicIcons";
import { RelativeTime } from "../components/RelativeTime";
import { Button } from "../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../components/ui/popover";
import { useQuietThreadShells } from "../state/entities";
import { buildThreadRouteParams } from "../threadRoutes";
import { j3Api } from "./j3Api";
import { runJ3, threadChannelId, useJ3Workspace } from "./j3Store";
import { useBotName } from "./useBots";

/** What bots asked of the user, then what changed while the user was elsewhere. */
export function InboxButton() {
  const { inbox, activity } = useJ3Workspace((state) => state.workspace);
  const threads = useQuietThreadShells();
  const botName = useBotName();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const goTo = (channelId: string | null, inboxItemId?: string) => {
    if (inboxItemId) {
      void runJ3("Could not clear it", () => j3Api.setInboxStatus(inboxItemId, "resolved"));
    }
    if (channelId === null) return;
    setOpen(false);
    const thread = threads.find((candidate) => threadChannelId(candidate.id) === channelId);
    void (thread
      ? navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
        })
      : navigate({ to: "/rooms/$channelId", params: { channelId } }));
  };
  const resolve = (id: string) =>
    void runJ3("Could not clear it", () => j3Api.setInboxStatus(id, "resolved"));
  const resolveAll = () => {
    for (const item of inbox) {
      void runJ3("Could not clear it", () => j3Api.setInboxStatus(item.id, "resolved"));
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={
              inbox.length === 0
                ? "Recent activity"
                : `Recent activity, ${inbox.length} waiting for you`
            }
            className="relative flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground outline-none transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-sidebar-row-hover"
          />
        }
      >
        <HistoryIcon className="size-4" />
        {inbox.length > 0 ? (
          <span aria-hidden className="absolute top-1 right-1 size-1.5 rounded-full bg-warning" />
        ) : null}
      </PopoverTrigger>
      <PopoverPopup align="start" width="lg" padding="compact" initialFocus={false}>
        {inbox.length === 0 && activity.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">
            Bots and plugins report here when something changes.
          </p>
        ) : null}
        {inbox.length > 0 ? (
          <section className="mb-2">
            <div className="flex h-7 items-center justify-between">
              <h3 className="text-xs font-medium text-muted-foreground">Waiting for you</h3>
              {inbox.length > 1 ? (
                <Button size="xs" variant="ghost-muted" onClick={resolveAll}>
                  Clear all
                </Button>
              ) : null}
            </div>
            <ul className="flex flex-col gap-1">
              {inbox.map((item) => (
                <li
                  key={item.id}
                  className="-mx-1.5 flex items-start gap-1.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-fill-hover"
                >
                  <button
                    type="button"
                    onClick={() => goTo(item.channelId, item.id)}
                    className="min-w-0 flex-1 cursor-pointer rounded-sm text-left text-sm leading-snug outline-none focus-visible:ring-1 focus-visible:ring-ring/50 focus-visible:ring-inset"
                  >
                    {item.summary}
                    <span className="mt-0.5 block text-2xs text-muted-foreground">
                      {botName(item.agentId)} · <RelativeTime timestamp={item.createdAt} />
                    </span>
                  </button>
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label="Mark as done"
                    onClick={() => resolve(item.id)}
                  >
                    <CheckIcon />
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {activity.length > 0 ? (
          <section>
            <h3 className="flex h-7 items-center text-xs font-medium text-muted-foreground">
              While you were away
            </h3>
            <ul>
              {activity.map((event) => (
                <li key={event.id}>
                  <button
                    type="button"
                    disabled={event.channelId === null}
                    onClick={() => goTo(event.channelId)}
                    className="-mx-2 flex w-[calc(100%+1rem)] cursor-pointer items-baseline gap-3 rounded-lg px-2 py-1.5 text-left text-sm outline-none transition-colors hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default disabled:hover:bg-transparent"
                  >
                    <span className="min-w-0 flex-1 break-words">{event.summary}</span>
                    <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                      <RelativeTime timestamp={event.createdAt} />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}
