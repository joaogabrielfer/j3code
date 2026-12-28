/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  J3WorkspaceSnapshot,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import type { ReactNode } from "react";

import {
  AlarmClockIcon,
  ChevronDownIcon,
  RobotIcon,
  FolderIcon,
  InboxIcon,
  LoaderCircleIcon,
  PlusIcon,
  StatusListIcon,
  TriangleAlertIcon,
} from "~/classicIcons";
import { ScheduledRelativeLabel } from "../components/settings/ScheduledRelativeLabel";
import { sidebarActivityAt } from "../components/Sidebar.logic";
import { InboxRowMark } from "../components/sidebar/SidebarThreadRow";
import { Button } from "../components/ui/button";
import { CollapsibleSectionHeader } from "../components/ui/collapsible-section-header";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../components/ui/menu";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { cn } from "../lib/utils";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { buildThreadRouteParams } from "../threadRoutes";
import { InboxButton } from "./InboxButton";
import { useJ3Ui, useJ3Workspace, type J3Lens } from "./j3Store";
import { openNewRoom } from "./NewRoomDialog";
import { roomName } from "./roomName";
import { OLD_AFTER_MS } from "./sidebarLens";
import { SidebarSigil } from "./SidebarSigil";
import { SidebarTreeRails, treeIndent } from "./SidebarTreeRails";
import { useStartChat } from "./useStartChat";

export const J3_BOTS_ROW = "j3:bots";
export const J3_ROW_CLASS =
  "group/j3-row relative flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left text-sm text-sidebar-muted-foreground outline-none transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=page]:bg-sidebar-row-active aria-[current=page]:text-sidebar-foreground";

const LENSES = [
  { id: "projects", label: "Projects", icon: FolderIcon },
  { id: "needs", label: "Needs you or finished", icon: InboxIcon },
  { id: "working", label: "Working", icon: LoaderCircleIcon },
  { id: "bots", label: "Bots and daemons", icon: RobotIcon },
  { id: "flat", label: "All threads by status", icon: StatusListIcon },
] as const satisfies ReadonlyArray<{ readonly id: J3Lens } & Record<string, unknown>>;

/** One quiet row above the list: which view this is, who waits for the user, what changed. */
export function SidebarViewBar(props: {
  readonly lens: J3Lens;
  /** The view a filter falls back to when it is switched off. */
  readonly homeLens: J3Lens;
  readonly counts: { readonly asks: number; readonly needs: number; readonly working: number };
  readonly onChange: (lens: J3Lens) => void;
}) {
  const { lens, counts } = props;
  const current = LENSES.find((entry) => entry.id === lens) ?? LENSES[0];
  const filtersNeeds = lens === "needs";
  return (
    <div className="mb-1 flex h-7 items-center gap-1">
      <Menu>
        <MenuTrigger
          render={
            <Button size="xs" variant="ghost-muted" aria-label={`Sidebar view: ${current.label}`} />
          }
        >
          <current.icon />
          <span className="truncate">{current.label}</span>
          <ChevronDownIcon className="size-3.5" />
        </MenuTrigger>
        <MenuPopup align="start">
          <MenuRadioGroup value={lens} onValueChange={(value: J3Lens) => props.onChange(value)}>
            {LENSES.map((entry) => {
              const count = entry.id === "needs" || entry.id === "working" ? counts[entry.id] : 0;
              return (
                <MenuRadioItem key={entry.id} value={entry.id} closeOnClick>
                  <span className="flex items-center gap-2">
                    <entry.icon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="flex-1">{entry.label}</span>
                    {count > 0 ? (
                      <span className="ps-4 text-xs text-muted-foreground tabular-nums">
                        {count}
                      </span>
                    ) : null}
                  </span>
                </MenuRadioItem>
              );
            })}
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
      <span className="ms-auto" />
      {counts.needs > 0 && !filtersNeeds ? (
        <Button size="xs" variant="ghost-muted" onClick={() => props.onChange("needs")}>
          <span
            aria-hidden
            className={cn(
              "size-1.5 rounded-full",
              counts.asks > 0 ? "bg-warning" : "bg-success-foreground",
            )}
          />
          <span className="tabular-nums">
            {counts.asks === 0
              ? `${counts.needs} finished`
              : counts.asks === 1
                ? "1 needs you"
                : `${counts.asks} need you`}
          </span>
        </Button>
      ) : null}
      {lens === props.homeLens ? null : (
        <Button size="xs" variant="ghost-muted" onClick={() => props.onChange(props.homeLens)}>
          Show all
        </Button>
      )}
      <InboxButton />
    </div>
  );
}

export function SidebarFold(props: {
  readonly rowId: string;
  readonly label: string;
  readonly count: number;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly action?: ReactNode;
  readonly className?: string | undefined;
}) {
  return (
    <li className={cn("group/j3-fold relative mx-0.5 h-8 list-none", props.className ?? "mt-1")}>
      <CollapsibleSectionHeader
        data-sidebar-row={props.rowId}
        aria-label={`${props.label} ${props.count}`}
        onClick={props.onToggle}
        expanded={props.expanded}
        variant="plain"
      >
        {props.label}
        {props.count > 0 ? (
          <span className="ms-1.5 text-inbox-detail font-normal tabular-nums opacity-80">
            {props.count}
          </span>
        ) : null}
      </CollapsibleSectionHeader>
      {props.action ? (
        <span className="absolute inset-y-0 end-1 flex items-center">{props.action}</span>
      ) : null}
    </li>
  );
}

/** Bots and daemons, above the projects: they outlive any one piece of work. */
export function SidebarBots(props: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly draftOpen: boolean;
  readonly now: string;
  readonly renderThread: (thread: EnvironmentThreadShell) => ReactNode;
}) {
  const closed = useJ3Ui((state) => state.closed);
  const toggle = useJ3Ui((state) => state.toggleSection);
  const start = useStartChat();
  const hasBots = useJ3Workspace((state) => state.workspace.bots.length > 0);
  const environmentId = usePrimaryEnvironmentId();
  const daemons =
    useEnvironmentQuery(
      environmentId === null
        ? null
        : serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
      useMessages(),
    ).data?.tasks ?? [];
  const isDormant = (thread: EnvironmentThreadShell) =>
    Date.parse(props.now) - sidebarActivityAt(thread) > OLD_AFTER_MS;
  const awake = props.threads.filter((thread) => !isDormant(thread));
  const dormant = props.threads.filter(isDormant);
  const count = props.threads.length + daemons.length;

  return (
    <>
      <SidebarFold
        rowId={J3_BOTS_ROW}
        label="Bots and daemons"
        count={count}
        expanded={!closed.bots}
        onToggle={() => toggle("bots")}
        action={
          <SharedTooltipTrigger
            label="New bot"
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label="New bot"
                onClick={() => void start("bot")}
              />
            }
          >
            <PlusIcon />
          </SharedTooltipTrigger>
        }
      />
      {closed.bots ? null : (
        <>
          {props.draftOpen ? (
            <li className="list-none">
              <span aria-current="page" className={J3_ROW_CLASS}>
                <RobotIcon className="size-4 shrink-0" />
                New bot
              </span>
            </li>
          ) : null}
          {awake.map(props.renderThread)}
          {environmentId === null
            ? null
            : daemons.map((task) => (
                <DaemonRow key={task.id} environmentId={environmentId} task={task} />
              ))}
          {count === 0 && !hasBots && !props.draftOpen ? (
            <li className="list-none">
              <button type="button" className={J3_ROW_CLASS} onClick={() => void start("bot")}>
                <RobotIcon className="size-4 shrink-0" />
                Start a bot that stays around
              </button>
            </li>
          ) : null}
          {dormant.length > 0 ? (
            <SidebarFold
              rowId="j3:dormant"
              label="Idle for a week"
              count={dormant.length}
              expanded={!closed.dormant}
              onToggle={() => toggle("dormant")}
            />
          ) : null}
          {closed.dormant ? null : dormant.map(props.renderThread)}
        </>
      )}
    </>
  );
}

type DaemonTask = {
  readonly id: ScheduledTaskId;
  readonly title: string;
  readonly enabled: boolean;
  readonly threadId: ThreadId | null;
  readonly nextRunAt: string | null;
  readonly lastRunStatus: string;
  readonly lastRunInProgress?: boolean | undefined;
};

function DaemonRow(props: { readonly environmentId: EnvironmentId; readonly task: DaemonTask }) {
  const { environmentId, task } = props;
  const navigate = useNavigate();
  return (
    <li className="list-none">
      <button
        type="button"
        data-sidebar-row={`j3:daemon:${task.id}`}
        data-sidebar-parent={J3_BOTS_ROW}
        className={J3_ROW_CLASS}
        onClick={() =>
          void (task.threadId !== null
            ? navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(scopeThreadRef(environmentId, task.threadId)),
              })
            : navigate({
                to: "/settings/scheduled-tasks",
                search: { environmentId, taskId: task.id },
              }))
        }
      >
        <AlarmClockIcon className={cn("size-4 shrink-0", !task.enabled && "opacity-50")} />
        <span className={cn("min-w-0 flex-1 truncate", !task.enabled && "opacity-60")}>
          {task.title}
        </span>
        {task.lastRunInProgress ? (
          <InboxRowMark kind="quiet" activity="working" label="Running" />
        ) : task.lastRunStatus === "failed" ? (
          <TriangleAlertIcon
            aria-label="Last run failed"
            className="size-3.5 shrink-0 text-destructive-foreground"
          />
        ) : null}
        <span className="shrink-0 text-inbox-detail tabular-nums">
          {!task.enabled ? (
            "Paused"
          ) : task.nextRunAt === null ? null : (
            <ScheduledRelativeLabel value={task.nextRunAt} />
          )}
        </span>
      </button>
    </li>
  );
}

type RoomEntry = J3WorkspaceSnapshot["rooms"][number];

/** Rooms in the order they were last spoken in, as `#name` rows of a folder or section. */
export function RoomRows(props: {
  readonly rooms: ReadonlyArray<RoomEntry>;
  readonly parentRow: string;
  readonly depth?: number;
  /** A closed folder keeps only the open room's row, as it does for threads. */
  readonly openOnly?: boolean;
}) {
  const openId = useParams({ strict: false, select: (params) => params.channelId });
  const depth = props.depth ?? 0;
  return props.rooms
    .filter((room) => !props.openOnly || room.channel.id === openId)
    .map((room) => {
      const isOpen = room.channel.id === openId;
      const mentionCount = isOpen ? 0 : (room.mentionCount ?? 0);
      const unreadCount = isOpen ? 0 : (room.unreadCount ?? 0);
      const hasMention = mentionCount > 0;
      const hasAmbientUnread = !hasMention && unreadCount > 0;
      return (
        <li key={room.channel.id} className="relative list-none" style={treeIndent(depth)}>
          <SidebarTreeRails depth={depth} />
          <Link
            to="/rooms/$channelId"
            params={{ channelId: room.channel.id }}
            data-sidebar-row={`j3:room:${room.channel.id}`}
            data-sidebar-parent={props.parentRow}
            aria-label={`Room ${room.channel.title}`}
            className={cn(J3_ROW_CLASS, depth > 0 && "gap-1.5 px-1.5")}
          >
            <SidebarSigil kind="room" />
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-inbox-title transition-colors group-hover/j3-row:text-sidebar-foreground group-aria-[current=page]/j3-row:text-sidebar-foreground",
                hasMention
                  ? "font-semibold text-sidebar-foreground"
                  : hasAmbientUnread
                    ? "font-medium text-sidebar-foreground/95"
                    : "font-medium text-sidebar-foreground/70",
              )}
            >
              {roomName(room.channel.title)}
            </span>
            {room.thinkingBotIds.length > 0 ? (
              <InboxRowMark kind="quiet" activity="working" label="Working" />
            ) : hasMention ? (
              <span
                aria-label={`${mentionCount} pings`}
                className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-2xs font-semibold text-primary-foreground tabular-nums"
              >
                {mentionCount > 99 ? "99+" : mentionCount}
              </span>
            ) : hasAmbientUnread ? (
              <span
                aria-label={`${unreadCount} unread`}
                className="size-1.5 shrink-0 rounded-full bg-sidebar-foreground/55"
              />
            ) : null}
          </Link>
        </li>
      );
    });
}

/** Rooms that belong to no project. */
export function SidebarRooms(props: { readonly rooms: ReadonlyArray<RoomEntry> }) {
  const closed = useJ3Ui((state) => state.closed.rooms === true);
  const toggle = useJ3Ui((state) => state.toggleSection);
  const hasBots = useJ3Workspace((state) => state.workspace.bots.length > 0);
  if (props.rooms.length === 0 && !hasBots) return null;
  return (
    <>
      <SidebarFold
        rowId="j3:rooms"
        label="Rooms"
        count={props.rooms.length}
        expanded={!closed}
        onToggle={() => toggle("rooms")}
        action={
          <SharedTooltipTrigger
            label="New room"
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label="New room"
                onClick={() => openNewRoom(null)}
              />
            }
          >
            <PlusIcon />
          </SharedTooltipTrigger>
        }
      />
      <RoomRows rooms={props.rooms} parentRow="j3:rooms" openOnly={closed} />
    </>
  );
}
