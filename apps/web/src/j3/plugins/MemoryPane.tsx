/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import type { J3OptMemEntry } from "@t3tools/contracts";
import { useState } from "react";

import {
  BrainIcon,
  EraserIcon,
  FoldVerticalIcon,
  PenLineIcon,
  SearchIcon,
  UnfoldVerticalIcon,
} from "~/classicIcons";
import { RelativeTime } from "~/components/RelativeTime";
import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";
import { j3Api } from "../j3Api";
import { runJ3 } from "../j3Store";
import { useBotName } from "../useBots";
import { useJ3Query } from "../useJ3Query";
import type { J3PaneProps } from "./J3PluginSurface";
import { RowActions, PANE_ROW_CLASS, PaneBody, PaneEmpty, PaneHeader } from "./PaneParts";

const NOTE_LIMIT = 280;
const GLOBAL_MEMORY_TREE_ID = "mem_global";

export function MemoryPane(props: J3PaneProps & { readonly treeId: string }) {
  const { visible } = props;
  const [scope, setScope] = useState<"local" | "global">("local");
  const treeId = scope === "global" ? GLOBAL_MEMORY_TREE_ID : props.treeId;
  const [mode, setMode] = useState<"note" | "search">("note");
  const [text, setText] = useState("");
  const [found, setFound] = useState<ReadonlyArray<J3OptMemEntry> | null>(null);
  const [opened, setOpened] = useState<{
    readonly key: string;
    readonly entries: ReadonlyArray<J3OptMemEntry>;
  } | null>(null);
  const { data, error, loading, reload } = useJ3Query(
    `memory:${treeId}`,
    async () => {
      const [wake, nodes] = await Promise.all([
        j3Api.optMemWake(treeId, 20),
        j3Api.optMemListNodes(treeId),
      ]);
      return { wake, nodes };
    },
    { visible },
  );
  const entries = data?.wake.recentEntries ?? [];
  const pending = data?.wake.pendingNapSpans.length ?? 0;
  const nodes = [...(data?.nodes ?? [])].sort((left, right) => right.lo - left.lo);
  const change = async (title: string, action: () => Promise<unknown>) => {
    await runJ3(title, action);
    await reload();
  };
  const submit = () => {
    const value = text.trim();
    if (mode === "search") {
      if (!value) return setFound(null);
      void runJ3("Could not search", async () =>
        setFound(await j3Api.optMemRecall({ treeId, query: value, mode: "fts", limit: 25 })),
      );
      return;
    }
    if (!value) return;
    setText("");
    void change("Could not save the note", () =>
      j3Api.optMemNote({ treeId, author: "you", content: value }),
    );
  };

  return (
    <>
      <PaneHeader>
        <div
          role="radiogroup"
          aria-label="Memory scope"
          className="relative grid shrink-0 grid-cols-2 items-center rounded-md bg-foreground/[0.06] p-0.5 ring-1 ring-inset ring-foreground/[0.07]"
        >
          <span
            aria-hidden
            className={cn(
              "pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 w-[calc(50%-2px)] rounded-sm bg-background/95 shadow-xs ring-1 ring-foreground/[0.08] transition-transform duration-150 ease-out motion-reduce:transition-none",
              scope === "global" && "translate-x-full",
            )}
          />
          <button
            type="button"
            role="radio"
            aria-checked={scope === "local"}
            onClick={() => {
              setScope("local");
              setFound(null);
              setOpened(null);
            }}
            className={cn(
              "relative z-10 flex h-5 cursor-pointer items-center justify-center rounded-sm px-2 text-2xs font-medium outline-none transition-colors focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
              scope === "local" ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            This chat
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={scope === "global"}
            onClick={() => {
              setScope("global");
              setFound(null);
              setOpened(null);
            }}
            className={cn(
              "relative z-10 flex h-5 cursor-pointer items-center justify-center rounded-sm px-2 text-2xs font-medium outline-none transition-colors focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
              scope === "global"
                ? "text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Global
          </button>
        </div>
        <span className="truncate text-muted-foreground tabular-nums">
          {data === null || data.wake.totalEntries === 0
            ? null
            : `${data.wake.totalEntries} notes, ${Math.ceil(data.wake.formattedContext.length / 4)} tokens`}
        </span>
        {pending > 0 ? (
          <SharedTooltipTrigger
            label="Fold older notes into summaries, so waking costs fewer tokens"
            render={
              <Button
                size="xs"
                variant="ghost-muted"
                className="ms-auto"
                onClick={() => void change("Could not condense", () => j3Api.optMemNap({ treeId }))}
              />
            }
          >
            <FoldVerticalIcon />
            Condense
          </SharedTooltipTrigger>
        ) : null}
      </PaneHeader>
      <PaneBody error={error}>
        <form
          className="mb-3 flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <InputGroup>
            <InputGroupAddon>{mode === "note" ? <PenLineIcon /> : <SearchIcon />}</InputGroupAddon>
            <InputGroupInput
              aria-label={mode === "note" ? "Remember something" : "Search notes"}
              placeholder={mode === "note" ? "Remember something" : "Search notes"}
              maxLength={NOTE_LIMIT}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </InputGroup>
          <ToggleGroup
            value={[mode]}
            onValueChange={([next]) => {
              if (next !== "note" && next !== "search") return;
              setMode(next);
              setText("");
              setFound(null);
            }}
          >
            <ToggleGroupItem value="note" aria-label="Add notes">
              <PenLineIcon className="size-3.5" />
            </ToggleGroupItem>
            <ToggleGroupItem value="search" aria-label="Search notes">
              <SearchIcon className="size-3.5" />
            </ToggleGroupItem>
          </ToggleGroup>
        </form>
        {mode === "search" && found !== null ? (
          <Section title="Found" count={found.length}>
            {found.map((entry) => (
              <NoteRow key={entry.id} entry={entry} />
            ))}
          </Section>
        ) : entries.length === 0 && !loading ? (
          <PaneEmpty
            icon={<BrainIcon />}
            title={scope === "global" ? "No global notes yet" : "Nothing remembered"}
            description={
              scope === "global"
                ? "Shared cross-agent memory. Agents can read or write here according to their Global memory permission."
                : "Short notes for this chat. Older ones fold into summaries, and the originals stay searchable."
            }
          />
        ) : (
          <>
            {entries.length > 0 ? (
              <Section title="Recent" count={entries.length}>
                {[...entries].reverse().map((entry) => (
                  <NoteRow key={entry.id} entry={entry} />
                ))}
              </Section>
            ) : null}
            {nodes.length > 0 ? (
              <Section title="Summaries" count={nodes.length}>
                {nodes.map((node) => {
                  const key = `${node.lo}:${node.hi}`;
                  const isOpen = opened?.key === key;
                  return (
                    <li key={key}>
                      <div className={cn(PANE_ROW_CLASS, node.stale && "text-muted-foreground")}>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm break-words">{node.summary}</span>
                          <span className="block text-2xs text-muted-foreground tabular-nums">
                            Notes {node.lo} to {node.hi}
                            {node.stale ? ", forgotten" : null}
                          </span>
                        </span>
                        <RowActions>
                          <SharedTooltipTrigger
                            label={isOpen ? "Hide the notes" : "Show the notes"}
                            render={
                              <Button
                                size="icon-xs"
                                variant="ghost-muted"
                                aria-label={isOpen ? "Hide the notes" : "Show the notes"}
                                onClick={() => {
                                  if (isOpen) return setOpened(null);
                                  void runJ3("Could not read the notes", async () => {
                                    const span = { treeId, lo: node.lo, hi: node.hi };
                                    setOpened({
                                      key,
                                      entries: (await j3Api.optMemZoom(span)).entries,
                                    });
                                  });
                                }}
                              />
                            }
                          >
                            <UnfoldVerticalIcon />
                          </SharedTooltipTrigger>
                          {node.stale ? null : (
                            <SharedTooltipTrigger
                              label="Forget"
                              render={
                                <Button
                                  size="icon-xs"
                                  variant="ghost-muted"
                                  aria-label="Forget"
                                  onClick={() =>
                                    void change("Could not forget", () =>
                                      j3Api.optMemForget({ treeId, lo: node.lo, hi: node.hi }),
                                    )
                                  }
                                />
                              }
                            >
                              <EraserIcon />
                            </SharedTooltipTrigger>
                          )}
                        </RowActions>
                      </div>
                      {isOpen ? (
                        <ul className="ms-3 border-s border-border/60 ps-3">
                          {opened.entries.map((entry) => (
                            <NoteRow key={entry.id} entry={entry} />
                          ))}
                        </ul>
                      ) : null}
                    </li>
                  );
                })}
              </Section>
            ) : null}
          </>
        )}
      </PaneBody>
    </>
  );
}

function Section(props: {
  readonly title: string;
  readonly count: number;
  readonly children: React.ReactNode;
}) {
  return (
    <section className="mb-3">
      <h3 className="flex h-7 items-center gap-1.5 text-xs font-medium text-muted-foreground">
        {props.title}
        <span className="font-normal tabular-nums opacity-80">{props.count}</span>
      </h3>
      <ul className="flex flex-col gap-px">{props.children}</ul>
    </section>
  );
}

function NoteRow(props: { readonly entry: J3OptMemEntry }) {
  const botName = useBotName();
  return (
    <li className="py-1.5">
      <span className="block text-sm break-words">{props.entry.content}</span>
      <span className="block text-2xs text-muted-foreground">
        {botName(props.entry.author)}, <RelativeTime timestamp={props.entry.createdAt} />
      </span>
    </li>
  );
}
