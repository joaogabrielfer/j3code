/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";

import { ArchiveIcon, ArchiveX, Trash2Icon } from "~/classicIcons";
import { ProjectFavicon } from "../components/ProjectFavicon";
import { RelativeTime } from "../components/RelativeTime";
import { Button } from "../components/ui/button";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { toastManager } from "../components/ui/toast";
import { useThreadActions } from "../hooks/useThreadActions";
import { useArchivedThreadSnapshots } from "../lib/archivedThreadsState";
import { cn } from "../lib/utils";
import { useIsArchiveShelfPulsing } from "./archiveAnimation";
import { useJ3Ui } from "./j3Store";
import { J3_ROW_CLASS, SidebarFold } from "./SidebarSections";

const PAGE = 20;
const ROW = "shelf:archived";

interface ArchivedShelfProps {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
}

/** Archived threads at the end of the list, read only while the shelf is open. */
export function ArchivedShelf(
  props: ArchivedShelfProps & { readonly className?: string | undefined },
) {
  const open = useJ3Ui((state) => state.archivedOpen);
  const pulsing = useIsArchiveShelfPulsing();
  return (
    <>
      <div
        data-j3-archive-drop="true"
        data-j3-archive-pulse={pulsing ? "true" : undefined}
        className={cn(
          "group/archive-drop rounded-lg transition-[background-color,box-shadow,transform] duration-150 ease-out",
          props.className,
        )}
      >
        <SidebarFold
          rowId={ROW}
          label="Archived"
          count={0}
          expanded={open}
          onToggle={() => useJ3Ui.setState({ archivedOpen: !open })}
          action={
            <span
              data-j3-archive-drop-hint=""
              className="pointer-events-none hidden items-center gap-1 rounded-md bg-foreground/10 px-1.5 py-0.5 text-2xs font-medium text-foreground"
            >
              <ArchiveIcon aria-hidden className="size-3" />
              Drop to archive
            </span>
          }
        />
      </div>
      {open ? <ArchivedRows {...props} /> : null}
    </>
  );
}

function ArchivedRows(props: ArchivedShelfProps) {
  const { snapshots, error, isLoading, refresh } = useArchivedThreadSnapshots(props.environmentIds);
  const { unarchiveThread, confirmAndDeleteThread } = useThreadActions();
  const [shown, setShown] = useState(PAGE);
  const threads = snapshots
    .flatMap(({ environmentId, snapshot }) => {
      const projects = new Map(snapshot.projects.map((project) => [project.id, project]));
      return snapshot.threads.map((thread) => ({
        ...presentThreadShell(environmentId, thread),
        project: projects.get(thread.projectId),
      }));
    })
    .toSorted((left, right) =>
      (right.archivedAt ?? right.createdAt).localeCompare(left.archivedAt ?? left.createdAt),
    );
  const act = async (title: string, action: () => Promise<{ readonly _tag: string }>) => {
    const result = await action();
    if (result._tag === "Success") refresh();
    else toastManager.add({ type: "error", title });
  };

  if (threads.length === 0) {
    return (
      <li className="list-none px-(--sidebar-row-content-inset) py-1.5 text-xs text-sidebar-muted-foreground">
        {error ?? (isLoading ? "Loading archived threads" : "Threads you archive wait here.")}
      </li>
    );
  }
  return (
    <>
      {threads.slice(0, shown).map((thread) => {
        const threadRef = scopeThreadRef(thread.environmentId, thread.id);
        return (
          <li
            key={`${thread.environmentId}:${thread.id}`}
            className="group/archived relative list-none"
          >
            <SharedTooltipTrigger
              label="Restore and open"
              side="right"
              render={
                <button
                  type="button"
                  data-sidebar-row={`j3:archived:${thread.id}`}
                  data-sidebar-parent={ROW}
                  className={J3_ROW_CLASS}
                  onClick={() =>
                    void act("Could not open the thread", () =>
                      unarchiveThread(threadRef, { navigate: true }),
                    )
                  }
                />
              }
            >
              {thread.project ? (
                <ProjectFavicon
                  project={{ ...thread.project, environmentId: thread.environmentId }}
                  className="size-4 shrink-0 opacity-70"
                />
              ) : (
                <span className="size-4 shrink-0" />
              )}
              <span className="min-w-0 flex-1 truncate">{thread.title}</span>
              <span className="shrink-0 text-inbox-detail tabular-nums group-focus-within/archived:invisible group-hover/archived:invisible pointer-coarse:invisible">
                <RelativeTime timestamp={thread.archivedAt ?? thread.createdAt} />
              </span>
            </SharedTooltipTrigger>
            <span className="absolute inset-y-0 end-1 flex items-center opacity-0 group-hover/archived:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
              <SharedTooltipTrigger
                label="Unarchive"
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={`Unarchive ${thread.title}`}
                    onClick={() =>
                      void act("Could not unarchive the thread", () => unarchiveThread(threadRef))
                    }
                  />
                }
              >
                <ArchiveX />
              </SharedTooltipTrigger>
              <SharedTooltipTrigger
                label="Delete"
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={`Delete ${thread.title}`}
                    onClick={() =>
                      void act("Could not delete the thread", () =>
                        confirmAndDeleteThread(threadRef, thread.title),
                      )
                    }
                  />
                }
              >
                <Trash2Icon />
              </SharedTooltipTrigger>
            </span>
          </li>
        );
      })}
      {threads.length > shown ? (
        <li className="list-none">
          <button
            type="button"
            data-sidebar-row="j3:archived:more"
            data-sidebar-parent={ROW}
            className={cn(J3_ROW_CLASS, "ps-9")}
            onClick={() => setShown((count) => count + PAGE)}
          >
            Show {Math.min(PAGE, threads.length - shown)} more
          </button>
        </li>
      ) : null}
    </>
  );
}
