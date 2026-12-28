/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useState } from "react";
import {
  ArrowLeftIcon,
  BlocksIcon,
  ChevronRightIcon,
  FileTextIcon,
  ListTodoIcon,
  PinIcon,
  PlusIcon,
  ScaleIcon,
  XIcon,
} from "~/classicIcons";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_ROW_CLASS,
  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
} from "~/components/chat/threadDetailsPanelStyles";
import { cn } from "~/lib/utils";
import { j3Api } from "./j3Api";
import { boardIdOf, runJ3 } from "./j3Store";
import { openJ3Ref } from "./plugins/J3PluginSurface";
import { pluginForRef } from "./plugins/types";
import { useJ3Query } from "./useJ3Query";

export type MediaCategory = "all" | "artifacts" | "boards" | "tasks" | "pinned";

export interface SharedMediaItem {
  readonly refUri: string;
  readonly label: string;
  readonly kind: "art" | "adr" | "board" | "task" | "other";
  readonly pinned: boolean;
  readonly subtitle?: string;
}

const MAX_INLINE_PREVIEW = 3;

function classifyRef(refUri: string): SharedMediaItem["kind"] {
  if (refUri.startsWith("art:")) return "art";
  if (refUri.startsWith("adr:")) return "adr";
  if (refUri.startsWith("board:") || refUri.startsWith("node:")) return "board";
  if (refUri.startsWith("task:")) return "task";
  return "other";
}

function iconForKind(kind: SharedMediaItem["kind"], refUri: string) {
  if (kind === "art") return FileTextIcon;
  if (kind === "adr") return ScaleIcon;
  if (kind === "board") return BlocksIcon;
  if (kind === "task") return ListTodoIcon;
  return pluginForRef(refUri)?.icon ?? FileTextIcon;
}

export function useChannelSharedMedia(channelId: string) {
  const query = useJ3Query(
    `media:${channelId}`,
    async () => {
      const [workingSet, artifacts, tasks] = await Promise.all([
        j3Api.listWorkingSet(channelId).catch(() => []),
        j3Api.listArtifacts({ channelId }).catch(() => []),
        j3Api.listQueueTasks({ channelId }).catch(() => []),
      ]);
      const byUri = new Map<string, SharedMediaItem>();
      for (const item of workingSet) {
        byUri.set(item.refUri, {
          refUri: item.refUri,
          label: item.title ?? item.refUri,
          kind: classifyRef(item.refUri),
          pinned: true,
        });
      }
      for (const artifact of artifacts) {
        const scheme = artifact.kind === "adr" ? "adr" : "art";
        const refUri = `${scheme}:${artifact.slug}`;
        const existing = byUri.get(refUri);
        byUri.set(refUri, {
          refUri,
          label: artifact.title || artifact.slug,
          kind: scheme,
          pinned: existing?.pinned ?? false,
          subtitle: `v${artifact.version}`,
        });
      }
      for (const task of tasks) {
        const refUri = `task:${task.id}`;
        const existing = byUri.get(refUri);
        byUri.set(refUri, {
          refUri,
          label: task.title,
          kind: "task",
          pinned: existing?.pinned ?? false,
          subtitle: task.status,
        });
      }
      const boardUri = `board:${boardIdOf(channelId)}`;
      if (!byUri.has(boardUri)) {
        byUri.set(boardUri, {
          refUri: boardUri,
          label: "Idea board",
          kind: "board",
          pinned: false,
        });
      }
      // Sort pinned items first, then artifacts/decisions, tasks, board.
      const order = { art: 1, adr: 2, task: 3, board: 4, other: 5 } as const;
      return [...byUri.values()].sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return order[a.kind] - order[b.kind];
      });
    },
    { visible: true },
  );

  return {
    items: query.data ?? [],
    reload: query.reload,
  };
}

/** Compact Media & shared section for the root Agent/Room card, replacing the top ShelfBar. */
export function SharedMediaSummaryRows(props: {
  readonly channelId: string;
  readonly panelRef: ScopedThreadRef;
  readonly onOpenAll: () => void;
}) {
  const { items } = useChannelSharedMedia(props.channelId);
  // Count meaningful items (excluding the default unpinned board placeholder).
  const realItems = items.filter((item) => item.pinned || item.kind !== "board");
  const preview = (realItems.length > 0 ? realItems : items).slice(0, MAX_INLINE_PREVIEW);

  return (
    <div className="flex flex-col gap-0.5">
      <button
        type="button"
        onClick={props.onOpenAll}
        className={cn(
          THREAD_DETAILS_PANEL_ROW_CLASS,
          "flex cursor-pointer items-center justify-between",
        )}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <BlocksIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
          <span className={cn("truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>Media & shared</span>
        </span>
        <span className="ms-auto flex shrink-0 items-center gap-1 text-xs font-normal text-muted-foreground tabular-nums">
          <span>{realItems.length}</span>
          <ChevronRightIcon aria-hidden className={THREAD_DETAILS_PANEL_CHEVRON_CLASS} />
        </span>
      </button>
      {preview.map((item) => {
        const Icon = iconForKind(item.kind, item.refUri);
        return (
          <button
            key={item.refUri}
            type="button"
            onClick={() => openJ3Ref(props.panelRef, item.refUri)}
            className={cn(
              THREAD_DETAILS_PANEL_ROW_CLASS,
              "flex cursor-pointer items-center justify-between",
            )}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/80" />
              <span className="truncate text-xs font-normal text-foreground/80">{item.label}</span>
            </span>
            <span className="ms-auto flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
              {item.pinned ? (
                <PinIcon aria-hidden className="size-3 text-muted-foreground/70" />
              ) : null}
              {item.subtitle ? <span>{item.subtitle}</span> : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}

const FILTER_TABS: ReadonlyArray<readonly [MediaCategory, string]> = [
  ["all", "All"],
  ["artifacts", "Docs"],
  ["boards", "Boards"],
  ["tasks", "Tasks"],
  ["pinned", "Pinned"],
];

/** Full slide-in Media & shared submenu aggregating all URIs for a chat or room. */
export function SharedMediaSubmenu(props: {
  readonly channelId: string;
  readonly panelRef: ScopedThreadRef;
  readonly onBack: () => void;
}) {
  const { items, reload } = useChannelSharedMedia(props.channelId);
  const [filter, setFilter] = useState<MediaCategory>("all");

  const filtered = items.filter((item) => {
    if (filter === "all") return true;
    if (filter === "artifacts") return item.kind === "art" || item.kind === "adr";
    if (filter === "boards") return item.kind === "board";
    if (filter === "tasks") return item.kind === "task";
    return item.pinned;
  });

  const pinBoard = async () => {
    const uri = `board:${boardIdOf(props.channelId)}`;
    await runJ3("Could not pin board", () =>
      j3Api.pinWorkingSet({ channelId: props.channelId, refUri: uri }),
    );
    void reload();
  };

  const unpin = async (refUri: string) => {
    await runJ3("Could not unpin item", () => j3Api.unpinWorkingSet(props.channelId, refUri));
    void reload();
  };

  const createArtifact = async () => {
    const created = await runJ3("Could not create artifact", () =>
      j3Api.createArtifact({
        channelId: props.channelId,
        kind: "markdown",
        title: "Untitled",
        content: "",
        author: "you",
      }),
    );
    if (!created) return;
    void reload();
    openJ3Ref(props.panelRef, `art:${created.slug}`);
  };

  return (
    <div className="flex flex-col" data-details-stack data-j3-drill="forward">
      <section data-workspace-tray className="flex flex-col">
        <div data-workspace-rows>
          <div data-thread-details-block>
            <div className="flex items-center justify-between gap-1">
              <button
                type="button"
                onClick={props.onBack}
                className={cn(
                  THREAD_DETAILS_PANEL_ROW_CLASS,
                  "flex flex-1 cursor-pointer items-center gap-2",
                )}
              >
                <ArrowLeftIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>Media & shared</span>
              </button>
              <button
                type="button"
                aria-label="New artifact"
                onClick={() => void createArtifact()}
                className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-black/[0.035] hover:text-foreground dark:hover:bg-white/[0.08]"
              >
                <PlusIcon className="size-3.5" />
              </button>
            </div>
          </div>
        </div>
        <div data-workspace-rows>
          <div data-thread-details-block>
            <div className="flex flex-wrap gap-1 px-1.5 py-1">
              {FILTER_TABS.map(([id, label]) => {
                const active = filter === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setFilter(id)}
                    className={cn(
                      "cursor-pointer rounded-md px-2 py-1 text-2xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      active
                        ? "bg-foreground/[0.11] text-foreground"
                        : "text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
        <div data-workspace-rows>
          <div data-thread-details-block>
            {filtered.length === 0 ? (
              <div
                className={cn(
                  "flex h-8 items-center text-xs text-muted-foreground",
                  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
                )}
              >
                Nothing here yet
              </div>
            ) : (
              <div className="flex flex-col gap-0.5">
                {filtered.map((item) => {
                  const Icon = iconForKind(item.kind, item.refUri);
                  return (
                    <div key={item.refUri} className="group/media flex items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => openJ3Ref(props.panelRef, item.refUri)}
                        className={cn(
                          THREAD_DETAILS_PANEL_ROW_CLASS,
                          "flex flex-1 cursor-pointer items-center justify-between",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <Icon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                          <span className="min-w-0 truncate text-inbox-title font-medium text-foreground/85">
                            {item.label}
                          </span>
                        </span>
                        {item.subtitle ? (
                          <span className="ms-auto shrink-0 text-2xs text-muted-foreground">
                            {item.subtitle}
                          </span>
                        ) : null}
                      </button>
                      {item.pinned ? (
                        <button
                          type="button"
                          aria-label={`Unpin ${item.label}`}
                          onClick={() => void unpin(item.refUri)}
                          className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-black/[0.05] hover:text-foreground group-hover/media:opacity-100 focus-visible:opacity-100 dark:hover:bg-white/[0.08]"
                        >
                          <XIcon className="size-3" />
                        </button>
                      ) : item.kind === "board" ? (
                        <button
                          type="button"
                          aria-label="Pin board"
                          onClick={() => void pinBoard()}
                          className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-black/[0.05] hover:text-foreground group-hover/media:opacity-100 focus-visible:opacity-100 dark:hover:bg-white/[0.08]"
                        >
                          <PinIcon className="size-3" />
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
