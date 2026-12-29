/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import type { ContextMenuSource, ScopedThreadRef } from "@t3tools/contracts";

import {
  ArchiveIcon,
  EllipsisIcon,
  FolderIcon,
  FolderPlusIcon,
  PlusIcon,
  RobotIcon,
} from "~/classicIcons";
import { contextMenuSourceOf } from "../contextMenuSource";
import { useNowMinute } from "../hooks/useNowMinute";
import { canTurnThreadIntoProject, useThreadActions } from "../hooks/useThreadActions";
import { sidebarActivityAt, type SidebarLift } from "../components/Sidebar.logic";
import { InboxRowMark, ThreadRenameInput } from "../components/sidebar/SidebarThreadRow";
import { Button } from "../components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../components/ui/menu";
import { toastManager } from "../components/ui/toast";
import { openThreadWorkspaceDialog } from "../state/threadWorkspace";
import { useIsThreadArchiving } from "./archiveAnimation";
import { j3Api } from "./j3Api";
import { runJ3, useJ3Ui } from "./j3Store";
import { J3_ROW_CLASS, SidebarFold } from "./SidebarSections";
import { useStartChat } from "./useStartChat";

const LIFETIME_MS = 24 * 60 * 60_000;

interface ScratchTrayProps {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly liftOf: (thread: EnvironmentThreadShell) => SidebarLift | null;
  readonly activeThreadKey: string | null;
  readonly renamingThreadKey: string | null;
  readonly renamingTitle: string;
  readonly onRenameTitleChange: (title: string) => void;
  readonly onCommitRename: (threadRef: ScopedThreadRef, title: string) => void;
  readonly onCancelRename: () => void;
  readonly onOpen: (threadRef: ScopedThreadRef) => void;
  readonly onContextMenu: (
    threadRef: ScopedThreadRef,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}

/** Chats outside any project. After a day without use one folds away; it is never deleted. */
export function ScratchTray(props: ScratchTrayProps) {
  const start = useStartChat();
  const closed = useJ3Ui((state) => state.closed);
  const toggle = useJ3Ui((state) => state.toggleSection);
  const now = Date.parse(`${useNowMinute()}:00.000Z`);
  const left = (thread: EnvironmentThreadShell) =>
    Math.min(1, 1 - (now - sidebarActivityAt(thread)) / LIFETIME_MS);
  const keeps = (thread: EnvironmentThreadShell) =>
    left(thread) > 0 ||
    isThreadWorking(thread) ||
    props.liftOf(thread) !== null ||
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === props.activeThreadKey;
  const fresh = props.threads.filter(keeps);
  const expired = props.threads.filter((thread) => !keeps(thread));
  const row = (thread: EnvironmentThreadShell) => (
    <ScratchRow key={thread.id} {...props} thread={thread} left={left(thread)} />
  );

  return (
    <section
      data-scratch-tray=""
      aria-label="Scratch chats"
      className="shrink-0 border-t border-sidebar-border px-(--sidebar-content-inset) pt-1 pb-1.5"
    >
      <ul className="flex flex-col gap-px">
        <SidebarFold
          rowId="j3:scratch"
          label="Scratch"
          count={fresh.length}
          expanded={!closed.scratch}
          onToggle={() => toggle("scratch")}
          action={
            <Button size="xs" variant="outline" onClick={() => void start("chat")}>
              <PlusIcon />
              New chat
            </Button>
          }
        />
        {closed.scratch || props.threads.length === 0 ? null : (
          <li className="list-none">
            <ul className="flex max-h-44 flex-col gap-px overflow-y-auto [scrollbar-width:none]">
              {fresh.map(row)}
              {expired.length > 0 ? (
                <SidebarFold
                  rowId="j3:expired"
                  label="Older than a day"
                  count={expired.length}
                  expanded={!closed.expired}
                  onToggle={() => toggle("expired")}
                />
              ) : null}
              {closed.expired ? null : expired.map(row)}
            </ul>
          </li>
        )}
      </ul>
    </section>
  );
}

function ScratchRow(
  props: ScratchTrayProps & { readonly thread: EnvironmentThreadShell; readonly left: number },
) {
  const { thread } = props;
  const { archiveThread, turnThreadIntoProject } = useThreadActions();
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const threadKey = scopedThreadKey(threadRef);
  const isArchiving = useIsThreadArchiving(threadKey);
  const lift = props.liftOf(thread);
  const hours = Math.max(1, Math.ceil(props.left * 24));

  const promoteToProject = async () => {
    // Without a folder of its own the chat has nothing to turn into a project, so pick one.
    if (!canTurnThreadIntoProject(threadRef)) {
      openThreadWorkspaceDialog(threadRef, "project");
      return;
    }
    const result = await turnThreadIntoProject(threadRef);
    toastManager.add(
      result._tag === "Success"
        ? { type: "success", title: "Project created", description: thread.title }
        : { type: "error", title: "Could not create the project" },
    );
  };

  if (props.renamingThreadKey === threadKey) {
    return (
      <li className="flex h-8 list-none items-center px-(--sidebar-row-content-inset)">
        <ThreadRenameInput
          title={props.renamingTitle}
          onTitleChange={props.onRenameTitleChange}
          onCommit={() => props.onCommitRename(threadRef, props.renamingTitle)}
          onCancel={props.onCancelRename}
        />
      </li>
    );
  }
  return (
    <li
      data-j3-archiving={isArchiving ? "true" : undefined}
      className="group/scratch relative list-none"
    >
      <button
        type="button"
        draggable
        data-sidebar-row={threadKey}
        data-sidebar-parent="j3:scratch"
        aria-current={props.activeThreadKey === threadKey ? "page" : undefined}
        className={J3_ROW_CLASS}
        onDragStart={(event) => {
          event.dataTransfer.setData(
            "application/x-j3-archive-thread",
            JSON.stringify({ environmentId: thread.environmentId, threadId: thread.id }),
          );
          event.dataTransfer.effectAllowed = "move";
        }}
        onClick={() => props.onOpen(threadRef)}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onContextMenu(
            threadRef,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
      >
        <span className="min-w-0 flex-1 truncate">{thread.title}</span>
        <InboxRowMark
          kind={lift ?? "quiet"}
          activity={isThreadWorking(thread) ? "working" : null}
          label={undefined}
        />
        <span className="w-6 shrink-0" aria-hidden="true" />
      </button>
      <span className="pointer-events-none absolute inset-y-0 end-1.5 flex w-6 items-center justify-end">
        {/* Lifetime bar smoothly morphs into the actions glyph on hover/focus/menu-open */}
        {props.left > 0 ? (
          <span
            role="img"
            aria-label={`Folds away in ${hours} ${hours === 1 ? "hour" : "hours"}`}
            className="h-0.5 w-5 origin-center overflow-hidden rounded-full bg-sidebar-border transition-[transform,opacity] duration-200 ease-out group-focus-within/scratch:scale-x-50 group-focus-within/scratch:opacity-0 group-hover/scratch:scale-x-50 group-hover/scratch:opacity-0 group-has-data-popup-open/scratch:scale-x-50 group-has-data-popup-open/scratch:opacity-0 pointer-coarse:opacity-0"
          >
            <span
              className="block h-full rounded-full bg-sidebar-muted-foreground"
              style={{ width: `${props.left * 100}%` }}
            />
          </span>
        ) : null}
      </span>
      <span className="absolute inset-y-0 end-1 flex items-center scale-75 opacity-0 transition-[transform,opacity] duration-200 ease-out group-hover/scratch:scale-100 group-hover/scratch:opacity-100 focus-within:scale-100 focus-within:opacity-100 has-data-popup-open:scale-100 has-data-popup-open:opacity-100 pointer-coarse:scale-100 pointer-coarse:opacity-100">
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={`Actions for ${thread.title}`}
              />
            }
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end" side="top">
            <MenuGroup>
              <MenuGroupLabel>Keep this chat as</MenuGroupLabel>
              <MenuItem
                onClick={() =>
                  void runJ3("Could not make it a bot", () => j3Api.makeBot(thread.id))
                }
              >
                <RobotIcon />A bot
              </MenuItem>
              <MenuItem onClick={() => openThreadWorkspaceDialog(threadRef, "project")}>
                <FolderIcon />
                Part of a project
              </MenuItem>
              <MenuItem onClick={() => void promoteToProject()}>
                <FolderPlusIcon />A new project
              </MenuItem>
            </MenuGroup>
            <MenuSeparator />
            <MenuItem onClick={() => void archiveThread(threadRef)}>
              <ArchiveIcon />
              Archive chat
            </MenuItem>
          </MenuPopup>
        </Menu>
      </span>
    </li>
  );
}
