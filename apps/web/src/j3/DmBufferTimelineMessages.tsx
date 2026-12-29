/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import type { EnvironmentId, ScopedThreadRef, ServerProviderSkill } from "@t3tools/contracts";
import { useState } from "react";
import { ClockIcon, SendIcon, XIcon } from "~/classicIcons";
import ChatMarkdown from "~/components/ChatMarkdown";
import { RelativeTime } from "~/components/RelativeTime";
import { cn } from "~/lib/utils";
import { j3Api } from "./j3Api";
import { runJ3, useJ3Workspace } from "./j3Store";
import { useJ3Query } from "./useJ3Query";

const FLUSHED_HEADER_RE = /^\[Buffered messages while quiet \((\d+)\)\]:\n/;

/**
 * Strips the internal `[Buffered messages while quiet (N)]:` framing added when
 * flushing buffered DM notes so the user sees their messages cleanly as normal bubbles.
 */
export function parseFlushedDmBufferText(text: string): ReadonlyArray<string> | null {
  const header = FLUSHED_HEADER_RE.exec(text);
  if (!header) return null;
  const count = Number(header[1] ?? "0");
  if (!Number.isFinite(count) || count <= 0) return null;
  const body = text.slice(header[0].length);
  const lines = body.split("\n");
  const messages: string[] = [];
  let i = 0;
  let expectedIndex = 1;
  while (i < lines.length && expectedIndex <= count) {
    const line = lines[i] ?? "";
    const prefix = `${expectedIndex}. `;
    if (line.startsWith(prefix)) {
      messages.push(line.slice(prefix.length));
      expectedIndex += 1;
      i += 1;
      // Attach any continuation lines belonging to this numbered item before the next number or blank separator.
      while (i < lines.length) {
        const nextLine = lines[i] ?? "";
        if (nextLine === "" && expectedIndex > count) break;
        if (expectedIndex <= count && nextLine.startsWith(`${expectedIndex}. `)) break;
        const last = messages.pop() ?? "";
        messages.push(`${last}\n${nextLine}`);
        i += 1;
      }
    } else {
      break;
    }
  }
  const trailing = lines.slice(i).join("\n").trim();
  if (trailing !== "") {
    messages.push(trailing);
  }
  return messages.length > 0 ? messages : null;
}

const BUFFER_MARKDOWN_EXTENSIONS = { userMessage: true, leadingWhitespace: true } as const;

/**
 * Renders pending buffered (quiet) DM messages inline at the bottom of the chat timeline
 * as right-aligned user bubbles styled distinctly as unseen, with one-click Send & wake / Remove.
 */
export function DmBufferTimelineMessages(props: {
  readonly threadId: string;
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | null;
  readonly skills: ReadonlyArray<ServerProviderSkill>;
  readonly markdownCwd: string | undefined;
}) {
  const { threadId } = props;
  const bufferCount = useJ3Workspace(
    (state) =>
      state.workspace.dmBufferCounts?.find((entry) => entry.threadId === threadId)?.count ?? 0,
  );
  const [flushing, setFlushing] = useState(false);

  const itemsQuery = useJ3Query(
    `dm-buffer-timeline:${threadId}:${bufferCount}`,
    () => j3Api.listDmBuffer(threadId).catch(() => []),
    { visible: bufferCount > 0 },
  );
  const items = itemsQuery.data ?? [];

  if (bufferCount === 0 || items.length === 0) return null;

  const removeItem = async (id: string) => {
    await runJ3("Could not remove buffered message", () => j3Api.deleteDmBufferItem(threadId, id));
    void itemsQuery.reload();
  };

  const flushNow = async () => {
    if (flushing) return;
    setFlushing(true);
    try {
      await runJ3("Could not wake agent", () => j3Api.flushDmBuffer(threadId));
      void itemsQuery.reload();
    } finally {
      setFlushing(false);
    }
  };

  return (
    <div className="messages-timeline-row-frame pt-1 pb-2">
      <div className="chat-content-lane flex flex-col gap-1" data-j3-dm-buffer-timeline="true">
        {items.map((item, index) => {
          const isFirst = index === 0;
          const isLast = index === items.length - 1;
          return (
            <div key={item.id} className="group @container flex flex-col items-end gap-1">
              <div className="relative flex max-w-[80%] items-center justify-end">
                <div
                  className={cn(
                    "min-w-0 rounded-2xl bg-message/55 px-3 py-2.5 text-sm text-message-foreground/75 ring-1 ring-inset ring-foreground/[0.06]",
                    !isFirst && "rounded-tr-md",
                    !isLast && "rounded-br-md",
                  )}
                >
                  <ChatMarkdown
                    text={item.body}
                    cwd={props.markdownCwd}
                    threadRef={props.threadRef ?? undefined}
                    skills={props.skills}
                    className="user-message-markdown text-message-foreground/80"
                    lineBreaks
                    parseRawHtml={false}
                    extensions={BUFFER_MARKDOWN_EXTENSIONS}
                    headingLevelOffset={3}
                  />
                </div>
                <div className="absolute end-full top-1/2 me-2 flex -translate-y-1/2 items-center gap-1 opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100">
                  <button
                    type="button"
                    aria-label="Remove queued message"
                    onClick={() => void removeItem(item.id)}
                    className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                </div>
              </div>
              {isLast ? (
                <div className="me-1 flex items-center gap-2 text-2xs text-muted-foreground/70">
                  <span className="inline-flex items-center gap-1">
                    <ClockIcon aria-hidden className="size-3 text-muted-foreground/65" />
                    Queued
                    <span aria-hidden>·</span>
                    <RelativeTime timestamp={item.createdAt} />
                  </span>
                  <button
                    type="button"
                    disabled={flushing}
                    onClick={() => void flushNow()}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-foreground/75 transition-colors hover:bg-foreground/[0.08] hover:text-foreground disabled:opacity-50"
                  >
                    <SendIcon aria-hidden className="size-2.5" />
                    {flushing ? "Sending..." : "Send now"}
                  </button>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
