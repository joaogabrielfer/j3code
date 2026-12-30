/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import { type ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import {
  ArchiveIcon,
  ArchiveX,
  ArrowLeftIcon,
  ArrowLeftRightIcon,
  ChevronRightIcon,
  ClockIcon,
  HashIcon,
  PencilIcon,
  PlusIcon,
  RobotIcon,
  Trash2Icon,
  UserIcon,
  UsersIcon,
} from "~/classicIcons";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_META_ACTION_CLASS,
  THREAD_DETAILS_PANEL_ROW_CLASS,
  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
} from "~/components/chat/threadDetailsPanelStyles";
import { ScrollArea } from "~/components/ui/scroll-area";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { cn } from "~/lib/utils";
import { readProject, readThreadShell } from "~/state/entities";
import { buildThreadRouteParams } from "~/threadRoutes";
import { j3Api } from "../j3Api";
import { runJ3, useJ3Workspace } from "../j3Store";
import { roomName } from "../roomName";
import { SharedMediaSubmenu, SharedMediaSummaryRows } from "../SharedMediaSection";
import { useRoomMembers } from "../useBots";

type RoomEntry = ReturnType<typeof useJ3Workspace.getState>["workspace"]["rooms"][number];
type RoomSubView = "root" | "members" | "media";

const AGENT_DM_AUTO_ARCHIVE_OPTIONS = [
  { value: "12", hours: 12, label: "12h" },
  { value: "24", hours: 24, label: "24h" },
  { value: "48", hours: 48, label: "48h" },
  { value: "168", hours: 168, label: "7d" },
  { value: "off", hours: null, label: "Off" },
] as const;

function resolveAutoArchiveValue(hours: number | null | undefined): string {
  if (hours === null) return "off";
  if (hours === undefined) return "24";
  const match = AGENT_DM_AUTO_ARCHIVE_OPTIONS.find((option) => option.hours === hours);
  return match ? match.value : "24";
}

/**
 * Floating room details & config card styled with the exact same
 * [data-thread-details-card] + [data-details-stack] charcoal surface as ThreadDetailsPanel.
 */
export function RoomConfigCard(props: {
  readonly room: RoomEntry;
  readonly panelRef: ScopedThreadRef;
  readonly closing?: boolean;
  readonly onClose: () => void;
  readonly onRename: () => void;
  readonly onDelete: () => void;
}) {
  const { room, panelRef } = props;
  const { channel } = room;
  const isAgentDm = channel.kind === "agent_dm";
  const autoArchiveValue = resolveAutoArchiveValue(channel.autoArchiveAfterHours);
  const autoArchiveLabel =
    AGENT_DM_AUTO_ARCHIVE_OPTIONS.find((option) => option.value === autoArchiveValue)?.label ??
    "24h";
  const bots = useJ3Workspace((state) => state.workspace.bots);
  const members = useRoomMembers(room.botIds);
  const [nav, setNav] = useState<{
    readonly view: RoomSubView;
    readonly dir: "forward" | "back" | null;
  }>({ view: "root", dir: null });

  const go = (view: RoomSubView, dir: "forward" | "back") => setNav({ view, dir });

  const memberSet = new Set(room.botIds);
  const addableBots = bots.filter((bot) => !memberSet.has(bot.id));

  const addMember = async (botId: string) => {
    await runJ3("Could not add agent to room", () =>
      j3Api.addChannelMember({
        channelId: channel.id,
        memberKind: "agent",
        memberId: botId,
      }),
    );
  };

  const projectForBot = (botId: string) => {
    const shell = readThreadShell(scopeThreadRef(panelRef.environmentId, ThreadId.make(botId)));
    if (!shell) return null;
    const project = readProject(scopeProjectRef(shell.environmentId, shell.projectId));
    return project && !project.isScratch ? project : null;
  };

  return (
    <>
      <div
        aria-hidden
        data-j3-panel-state={props.closing ? "closing" : "open"}
        onClick={props.onClose}
        className={cn(
          "fixed inset-0 z-45 bg-black/50 backdrop-blur-xs transition-opacity duration-150 sm:hidden",
          props.closing ? "pointer-events-none opacity-0" : "opacity-100",
        )}
      />
      <aside
        data-thread-details-panel="inline"
        data-j3-panel-state={props.closing ? "closing" : "open"}
        className={cn(
          "absolute top-12 right-2 left-2 z-20 w-auto max-h-[calc(100%-4rem)] sm:left-auto sm:right-3 sm:w-72",
          "max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:z-50 max-sm:flex max-sm:max-h-[82dvh] max-sm:w-full max-sm:flex-col max-sm:overflow-hidden max-sm:rounded-t-3xl max-sm:rounded-b-none max-sm:border-x-0 max-sm:border-b-0 max-sm:border-t max-sm:border-border/70 max-sm:bg-popover/85 max-sm:pb-safe max-sm:shadow-2xl max-sm:backdrop-blur-2xl",
          "max-sm:animate-none! max-sm:transition-[opacity,translate] max-sm:duration-180 max-sm:ease-out motion-reduce:max-sm:transition-none",
          props.closing
            ? "max-sm:pointer-events-none max-sm:translate-y-6 max-sm:opacity-0"
            : "starting:max-sm:translate-y-6 starting:max-sm:opacity-0",
        )}
      >
        <div
          aria-hidden
          className="mx-auto mt-2.5 mb-1 h-1 w-10 shrink-0 rounded-full bg-foreground/20 sm:hidden"
        />
        <div
          data-thread-details-card
          className="isolate contain-paint grid max-h-full grid-rows-[minmax(0,1fr)] overflow-hidden rounded-2xl shadow-lg max-sm:min-h-0 max-sm:flex-1 max-sm:rounded-none! max-sm:bg-transparent! max-sm:pb-4 max-sm:shadow-none! max-sm:backdrop-blur-none"
        >
          <ScrollArea scrollFade className="min-h-0">
            {nav.view === "media" ? (
              <SharedMediaSubmenu
                channelId={channel.id}
                panelRef={panelRef}
                onBack={() => go("root", "back")}
              />
            ) : nav.view === "members" ? (
              <div className="flex flex-col" data-details-stack data-j3-drill="forward">
                <section data-workspace-tray className="flex flex-col">
                  <div data-workspace-rows>
                    <div data-thread-details-block>
                      <button
                        type="button"
                        onClick={() => go("root", "back")}
                        className={cn(
                          THREAD_DETAILS_PANEL_ROW_CLASS,
                          "flex cursor-pointer items-center gap-2 max-sm:min-h-10",
                        )}
                      >
                        <ArrowLeftIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                        <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>Add agent to room</span>
                      </button>
                    </div>
                  </div>
                  <div data-workspace-rows>
                    <div data-thread-details-block>
                      {addableBots.length === 0 ? (
                        <div
                          className={cn(
                            "flex h-8 items-center text-xs text-muted-foreground max-sm:min-h-10",
                            THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
                          )}
                        >
                          Every agent is already in this room
                        </div>
                      ) : (
                        addableBots.map((bot) => {
                          const project = projectForBot(bot.id);
                          return (
                            <button
                              key={bot.id}
                              type="button"
                              onClick={() => void addMember(bot.id)}
                              className={cn(
                                THREAD_DETAILS_PANEL_ROW_CLASS,
                                "flex cursor-pointer items-center justify-between max-sm:min-h-10",
                              )}
                            >
                              <span className="flex min-w-0 items-center gap-2.5">
                                {project ? (
                                  <ProjectFavicon project={project} className="size-3.5 shrink-0" />
                                ) : (
                                  <RobotIcon
                                    aria-hidden
                                    className={THREAD_DETAILS_PANEL_ICON_CLASS}
                                  />
                                )}
                                <span className="truncate text-inbox-title font-medium text-foreground/85">
                                  @{bot.name}
                                </span>
                              </span>
                              <PlusIcon
                                aria-hidden
                                className="ms-auto size-3.5 text-muted-foreground"
                              />
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                </section>
              </div>
            ) : (
              <div
                className="flex flex-col"
                data-details-stack
                data-j3-drill={nav.dir ?? undefined}
              >
                <section data-workspace-tray className="flex flex-col">
                  {/* Room identity */}
                  <div data-workspace-rows>
                    <div data-thread-details-block>
                      <div
                        className={cn(
                          "flex min-w-0 items-center justify-between gap-2 max-sm:h-auto max-sm:min-h-10",
                          isAgentDm ? "min-h-8 py-1.5" : "h-8",
                          THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          {isAgentDm ? (
                            <ArrowLeftRightIcon
                              aria-hidden
                              className={THREAD_DETAILS_PANEL_ICON_CLASS}
                            />
                          ) : (
                            <HashIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                          )}
                          <span className="flex min-w-0 flex-col">
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span
                                className={cn(
                                  "truncate text-inbox-title font-medium text-foreground/90",
                                  THREAD_DETAILS_PANEL_LABEL_CLASS,
                                )}
                              >
                                {isAgentDm ? channel.title : roomName(channel.title)}
                              </span>
                              {channel.archivedAt ? (
                                <span className="shrink-0 text-2xs font-normal text-muted-foreground">
                                  Archived
                                </span>
                              ) : null}
                            </span>
                            {isAgentDm ? (
                              <span className="truncate text-2xs font-normal text-muted-foreground">
                                1:1 Agent DM
                              </span>
                            ) : null}
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={props.onRename}
                          aria-label="Rename room"
                          className={cn(
                            "inline-flex shrink-0 cursor-pointer items-center max-sm:min-h-8 max-sm:min-w-8 max-sm:justify-center",
                            THREAD_DETAILS_PANEL_META_ACTION_CLASS,
                          )}
                        >
                          <PencilIcon className="size-3" />
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Members */}
                  <div data-workspace-rows>
                    <div data-thread-details-block>
                      <div className="flex items-center justify-between px-2.5 pt-1 pb-0.5">
                        <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                          <UsersIcon aria-hidden className="size-3.5" />
                          Members ·{" "}
                          {room.botIds.length + (!isAgentDm || channel.userJoined ? 1 : 0)}
                        </span>
                        {isAgentDm ? null : (
                          <button
                            type="button"
                            onClick={() => go("members", "forward")}
                            className={cn(
                              "inline-flex cursor-pointer items-center gap-0.5 max-sm:min-h-8 max-sm:px-2",
                              THREAD_DETAILS_PANEL_META_ACTION_CLASS,
                            )}
                          >
                            <PlusIcon className="size-3" />
                            Add
                          </button>
                        )}
                      </div>
                      <div
                        className={cn(
                          "flex h-8 min-w-0 items-center justify-between max-sm:h-auto max-sm:min-h-10",
                          THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <UserIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                          <span className="truncate text-inbox-title font-medium text-foreground/85">
                            You
                          </span>
                        </span>
                        <span className="text-2xs text-muted-foreground">
                          {isAgentDm && !channel.userJoined ? "Watching" : "Owner"}
                        </span>
                      </div>
                      {members.map((member) => {
                        const project = projectForBot(member.id);
                        const isThinking = room.thinkingBotIds.includes(member.id);
                        const normalizedTitle = member.title
                          .normalize("NFKD")
                          .toLowerCase()
                          .replace(/[^a-z0-9]+/g, "-")
                          .replace(/^-+|-+$/g, "");
                        const showTitle =
                          member.title !== "" &&
                          normalizedTitle !== member.handle.toLowerCase() &&
                          member.title.toLowerCase() !== member.handle.toLowerCase();
                        return (
                          <Link
                            key={member.id}
                            to="/$environmentId/$threadId"
                            params={buildThreadRouteParams({
                              environmentId: panelRef.environmentId,
                              threadId: ThreadId.make(member.id),
                            })}
                            className={cn(
                              THREAD_DETAILS_PANEL_ROW_CLASS,
                              "flex items-center justify-between max-sm:h-auto max-sm:min-h-10",
                              showTitle && "h-auto min-h-8 py-1.5",
                            )}
                          >
                            <span className="flex min-w-0 items-center gap-2.5">
                              {project ? (
                                <ProjectFavicon project={project} className="size-3.5 shrink-0" />
                              ) : (
                                <RobotIcon
                                  aria-hidden
                                  className={THREAD_DETAILS_PANEL_ICON_CLASS}
                                />
                              )}
                              <span className="flex min-w-0 flex-col">
                                <span className="truncate text-inbox-title font-medium text-foreground/85">
                                  @{member.handle}
                                </span>
                                {showTitle ? (
                                  <span className="truncate text-2xs font-normal text-muted-foreground">
                                    {member.title}
                                  </span>
                                ) : null}
                              </span>
                            </span>
                            <span className="ms-auto flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
                              {isThinking ? <span>Working</span> : null}
                              <ChevronRightIcon
                                aria-hidden
                                className={THREAD_DETAILS_PANEL_CHEVRON_CLASS}
                              />
                            </span>
                          </Link>
                        );
                      })}
                    </div>
                  </div>

                  {/* Media & shared (replaces top ShelfBar) */}
                  <div data-workspace-rows>
                    <div data-thread-details-block>
                      <SharedMediaSummaryRows
                        channelId={channel.id}
                        panelRef={panelRef}
                        onOpenAll={() => go("media", "forward")}
                      />
                    </div>
                  </div>

                  {/* Room actions */}
                  <div data-workspace-rows>
                    <div data-thread-details-block>
                      {isAgentDm ? (
                        <div
                          className={cn(
                            "flex h-8 min-w-0 items-center justify-between gap-2 max-sm:h-auto max-sm:min-h-10",
                            THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-2.5">
                            <ClockIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                            <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>Auto-archive</span>
                          </span>
                          <Select
                            value={autoArchiveValue}
                            onValueChange={(value) => {
                              const option = AGENT_DM_AUTO_ARCHIVE_OPTIONS.find(
                                (candidate) => candidate.value === value,
                              );
                              if (!option) return;
                              void runJ3("Could not update auto-archive", () =>
                                j3Api.setChannelAutoArchiveHours(channel.id, option.hours),
                              );
                            }}
                          >
                            <SelectTrigger
                              size="xs"
                              variant="ghost"
                              aria-label="Auto-archive"
                              className="w-auto min-w-0 shrink-0"
                            >
                              <SelectValue>{autoArchiveLabel}</SelectValue>
                            </SelectTrigger>
                            <SelectPopup
                              align="end"
                              alignItemWithTrigger={false}
                              matchTriggerWidth={false}
                            >
                              {AGENT_DM_AUTO_ARCHIVE_OPTIONS.map((option) => (
                                <SelectItem hideIndicator key={option.value} value={option.value}>
                                  {option.label}
                                </SelectItem>
                              ))}
                            </SelectPopup>
                          </Select>
                        </div>
                      ) : null}
                      {channel.kind === "group" || channel.kind === "subagent" || isAgentDm ? (
                        <button
                          type="button"
                          onClick={() =>
                            void runJ3(
                              isAgentDm
                                ? channel.archivedAt
                                  ? "Could not unarchive agent chat"
                                  : "Could not archive agent chat"
                                : channel.archivedAt
                                  ? "Could not unarchive group"
                                  : "Could not archive group",
                              () => j3Api.archiveChannel(channel.id, !channel.archivedAt),
                            )
                          }
                          className={cn(
                            THREAD_DETAILS_PANEL_ROW_CLASS,
                            "flex cursor-pointer items-center gap-2.5 max-sm:min-h-10",
                          )}
                        >
                          {channel.archivedAt ? (
                            <ArchiveX aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                          ) : (
                            <ArchiveIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                          )}
                          <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>
                            {isAgentDm
                              ? channel.archivedAt
                                ? "Unarchive DM"
                                : "Archive DM"
                              : channel.archivedAt
                                ? "Unarchive group"
                                : "Archive group"}
                          </span>
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={props.onDelete}
                        className={cn(
                          THREAD_DETAILS_PANEL_ROW_CLASS,
                          "flex cursor-pointer items-center gap-2.5 text-destructive/85 hover:text-destructive max-sm:min-h-10",
                        )}
                      >
                        <Trash2Icon aria-hidden className="size-4 shrink-0" />
                        <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>Delete room</span>
                      </button>
                    </div>
                  </div>
                </section>
              </div>
            )}
          </ScrollArea>
        </div>
      </aside>
    </>
  );
}
