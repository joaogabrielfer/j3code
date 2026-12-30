/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import type { J3ChannelMessage, ScopedThreadRef } from "@t3tools/contracts";
import { ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { memo, useEffect, useState } from "react";

import { EyeOffIcon, HashIcon, PanelRightIcon, SquareMenuIcon } from "~/classicIcons";
import { ChatRightPanel } from "../../components/chat/ChatRightPanel";
import {
  RightPanelMaximizeControl,
  WorkspaceTitlebarControls,
} from "../../components/chat/PanelLayoutControls";
import ChatMarkdown from "../../components/ChatMarkdown";
import { RelativeTime } from "../../components/RelativeTime";
import { InboxRowMark } from "../../components/sidebar/SidebarThreadRow";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { SidebarInset } from "../../components/ui/sidebar";
import { Toggle } from "../../components/ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { useStableCallback } from "../../hooks/useStableCallback";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { usePanelAnimationSettings, usePanelPresence } from "../../panelAnimations";
import {
  selectActiveRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../../rightPanelStore";
import { useQuietThreadShells } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { buildThreadRouteParams } from "../../threadRoutes";
import { j3Api } from "../j3Api";
import { runJ3, useJ3Workspace } from "../j3Store";
import { J3PluginSurface } from "../plugins/J3PluginSurface";
import { roomName } from "../roomName";
import { useBotHandle, useBotHandles } from "../useBots";
import { useJ3Query } from "../useJ3Query";
import { BotAvatar } from "./BotAvatar";
import { RoomComposer } from "./RoomComposer";
import { RoomConfigCard } from "./RoomConfigCard";

const IDLE_MS = 5_000;
const BUSY_MS = 1_500;
const NO_IDS: ReadonlySet<string> = new Set();
const NO_RECORDS = {};
const NO_LABELS: ReadonlyMap<string, string> = new Map();
const ignore = () => undefined;
const lastMarkedReadByChannel = new Map<string, string | null>();

export function RoomView(props: { readonly channelId: string }) {
  const { channelId } = props;
  const status = useJ3Workspace((state) => state.status);
  const room = useJ3Workspace(
    (state) =>
      state.workspace.rooms.find((candidate) => candidate.channel.id === channelId) ??
      state.workspace.subagentRooms?.find((candidate) => candidate.channel.id === channelId),
  );
  const environmentId = usePrimaryEnvironmentId();
  if (room === undefined || environmentId === null) {
    return (
      <SidebarInset className="h-dvh min-h-0 overflow-hidden">
        <WorkspacePageHeader electron={isElectron} />
        <p className="m-auto max-w-sm px-6 text-center text-sm text-muted-foreground">
          {status === "loading"
            ? null
            : status === "unavailable"
              ? "Rooms are not reachable. Restart the app so its server picks them up."
              : "This room no longer exists."}
        </p>
      </SidebarInset>
    );
  }
  return (
    <Room room={room} panelRef={{ environmentId, threadId: ThreadId.make(`room:${channelId}`) }} />
  );
}

type RoomEntry = ReturnType<typeof useJ3Workspace.getState>["workspace"]["rooms"][number];

function Room(props: { readonly room: RoomEntry; readonly panelRef: ScopedThreadRef }) {
  const { room, panelRef } = props;
  const { channel } = room;
  const botName = useBotHandle();
  const navigate = useNavigate();
  const [layoutElement, setLayoutElement] = useState<HTMLElement | null>(null);
  const [chatColumnElement, setChatColumnElement] = useState<HTMLElement | null>(null);
  const [chatColumnNarrow, setChatColumnNarrow] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const panel = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, panelRef),
  );
  // Mirror ChatView's responsive details-menu hiding when the right panel squeezes the chat column.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks chat column width via shared observeResize to match ChatView's narrow-column menu collapse
  useEffect(() => {
    if (!chatColumnElement) return;
    const update = () => {
      const narrow = panel.isOpen && chatColumnElement.clientWidth < 540;
      setChatColumnNarrow(narrow);
      if (narrow) setConfigOpen(false);
    };
    update();
    return observeResize(chatColumnElement, update);
  }, [chatColumnElement, panel.isOpen]);
  const showConfigButton = !chatColumnNarrow;
  const effectiveConfigOpen = showConfigButton && configOpen;
  const { active: panelAnimationsActive, durationMs: panelAnimationDurationMs } =
    usePanelAnimationSettings();
  const configPresence = usePanelPresence(
    effectiveConfigOpen,
    true,
    panelAnimationsActive,
    channel.id,
    140,
  );
  const rightPanelPresence = usePanelPresence(
    panel.isOpen,
    panel,
    panelAnimationsActive,
    channel.id,
    panelAnimationDurationMs,
  );
  const thinking = room.thinkingBotIds;
  const channelMembers = useJ3Query(
    `members:${channel.id}`,
    () => j3Api.listChannelMembers(channel.id),
    {
      visible: channel.kind === "subagent",
      everyMs: thinking.length > 0 ? BUSY_MS : IDLE_MS,
    },
  );
  const subagentMemberIds = channelMembers.data
    ? channelMembers.data
        .filter((member) => member.memberKind === "agent")
        .map((member) => member.memberId)
    : room.botIds;
  const messages = useJ3Query(
    `messages:${channel.id}`,
    () => j3Api.listChannelMessages(channel.id),
    {
      visible: true,
      everyMs: thinking.length > 0 ? BUSY_MS : IDLE_MS,
    },
  );

  // Opening a room marks it read only when unread or a new message arrives, avoiding redundant
  // POST + full workspace refresh bursts on every already-read room switch.
  const latestMessageId = messages.data?.at(-1)?.id ?? null;
  const hasUnread = (room.unreadCount ?? 0) > 0 || (room.mentionCount ?? 0) > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- advances the user's read cursor on the server when viewing an unread room or receiving a new message
  useEffect(() => {
    const prevMarked = lastMarkedReadByChannel.get(channel.id);
    if (!hasUnread && prevMarked === latestMessageId) return;
    if (!hasUnread && prevMarked === undefined) {
      lastMarkedReadByChannel.set(channel.id, latestMessageId);
      return;
    }
    lastMarkedReadByChannel.set(channel.id, latestMessageId);
    void j3Api
      .markRoomRead(channel.id)
      .then(() => useJ3Workspace.getState().refresh())
      .catch(() => undefined);
  }, [channel.id, hasUnread, latestMessageId]);

  const pendingRoomInboxIds = useJ3Workspace((state) =>
    state.workspace.inbox
      .filter((item) => item.channelId === channel.id)
      .map((item) => item.id)
      .join(","),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-acknowledges inbox items on the server when the user views the room
  useEffect(() => {
    if (!pendingRoomInboxIds) return;
    for (const id of pendingRoomInboxIds.split(",")) {
      if (id) void runJ3("Could not clear room inbox", () => j3Api.setInboxStatus(id, "resolved"));
    }
  }, [pendingRoomInboxIds]);

  const rename = async (name: string) => {
    setRenaming(false);
    if (name.trim() === "" || name.trim() === channel.title) return;
    await runJ3("Could not rename the room", () => j3Api.selfRenameChannel(channel.id, name));
  };
  const remove = async () => {
    const removed = await runJ3("Could not delete the room", async () => {
      await j3Api.deleteRoom(channel.id);
      return true;
    });
    if (removed) void navigate({ to: "/" });
  };

  const handleShareWhisper = useStableCallback(async (id: string) => {
    await runJ3("Could not share the message", () => j3Api.broadcastWhisper(id));
    await messages.reload();
  });

  const panelToggleControls = (
    <div className="flex items-center gap-1 [-webkit-app-region:no-drag]">
      {showConfigButton ? (
        <Toggle
          size="sm"
          variant="ghost"
          pressed={effectiveConfigOpen}
          aria-label="Toggle room details"
          onPressedChange={() => setConfigOpen((open) => !open)}
        >
          <SquareMenuIcon className="size-4" />
        </Toggle>
      ) : null}
      <Toggle
        size="sm"
        variant="ghost"
        pressed={panel.isOpen}
        aria-label="Toggle right panel"
        onPressedChange={() =>
          panel.isOpen
            ? useRightPanelStore.getState().close(panelRef)
            : useRightPanelStore.getState().show(panelRef)
        }
      >
        <PanelRightIcon className="size-4" />
      </Toggle>
    </div>
  );

  return (
    <SidebarInset className="relative h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div ref={setLayoutElement} className="flex min-h-0 min-w-0 flex-1">
        <div
          ref={setChatColumnElement}
          className={cn(
            "relative flex min-h-0 min-w-0 flex-col bg-background",
            panel.isOpen && panel.maximized ? "w-0 flex-none overflow-hidden" : "flex-1",
          )}
        >
          <WorkspacePageHeader
            electron={isElectron}
            reserveNativeControls={isElectron && !panel.isOpen}
          >
            {isElectron ? (
              <span
                aria-hidden
                className="pointer-events-none fixed top-[var(--workspace-controls-top)] right-[var(--workspace-controls-right)] h-[var(--workspace-topbar-height)] w-36 [-webkit-app-region:no-drag]"
              />
            ) : null}
            <HashIcon className="size-4 shrink-0 text-muted-foreground" />
            {renaming ? (
              <form
                className="w-64 [-webkit-app-region:no-drag]"
                onSubmit={(event) => {
                  event.preventDefault();
                  void rename(String(new FormData(event.currentTarget).get("name") ?? ""));
                }}
              >
                <Input
                  name="name"
                  size="compact"
                  autoFocus
                  aria-label="Room name"
                  defaultValue={channel.title}
                  onBlur={(event) => void rename(event.target.value)}
                />
              </form>
            ) : (
              <h1 className="min-w-0 truncate text-sm font-medium">{roomName(channel.title)}</h1>
            )}
          </WorkspacePageHeader>
          {configPresence.present ? (
            <RoomConfigCard
              room={room}
              panelRef={panelRef}
              closing={!effectiveConfigOpen}
              onRename={() => {
                setConfigOpen(false);
                setRenaming(true);
              }}
              onDelete={() => {
                setConfigOpen(false);
                void remove();
              }}
            />
          ) : null}
          <div
            className={cn(
              "flex min-h-0 flex-1 flex-col transition-[padding-right] duration-180 ease-out motion-reduce:transition-none",
              effectiveConfigOpen && "lg:pr-76",
            )}
          >
            {channel.kind === "subagent" && subagentMemberIds.length > 0 ? (
              <SubagentMemberStrip
                memberIds={subagentMemberIds}
                thinkingIds={thinking}
                environmentId={panelRef.environmentId}
              />
            ) : null}
            <Messages
              messages={messages.data ?? []}
              loading={messages.loading}
              error={messages.error}
              thinking={thinking}
              botName={botName}
              panelRef={panelRef}
              onShare={handleShareWhisper}
            />
            {channel.kind === "subagent" && !channel.userJoined ? (
              <div className="chat-composer-lane shrink-0 pb-4 sm:pb-5">
                <div className="mx-auto flex w-full max-w-(--chat-content-max-width) items-center justify-between gap-3 rounded-2xl border border-border/70 bg-card/70 px-4 py-3 text-sm">
                  <span className="text-muted-foreground">
                    Watching this subagent room quietly. Join to send messages or ping members.
                  </span>
                  <Button
                    size="sm"
                    onClick={() =>
                      void runJ3("Could not join room", () => j3Api.joinChannelAsUser(channel.id))
                    }
                  >
                    Join room
                  </Button>
                </div>
              </div>
            ) : (
              <RoomComposer
                key={channel.id}
                environmentId={panelRef.environmentId}
                room={room}
                onSent={messages.reload}
              />
            )}
          </div>
        </div>
        {rightPanelPresence.present ? (
          <RoomPanel
            channelId={channel.id}
            projectId={channel.projectId}
            panelRef={panelRef}
            layoutElement={layoutElement}
            open={panel.isOpen}
            panelToggleControls={panelToggleControls}
          />
        ) : null}
      </div>
      <WorkspaceTitlebarControls
        showMaximizeControl
        rightPanelOpen={panel.isOpen}
        animationsActive={panelAnimationsActive}
        maximized={panel.maximized ?? false}
        onToggleMaximized={() =>
          useRightPanelStore.getState().setMaximized(panelRef, !(panel.maximized ?? false))
        }
        maximizeShortcutLabel={null}
      >
        {panelToggleControls}
      </WorkspaceTitlebarControls>
    </SidebarInset>
  );
}

const UNTITLED_THREAD_TITLES = new Set(["", "New thread", "New chat"]);

function SubagentMemberStrip(props: {
  readonly memberIds: ReadonlyArray<string>;
  readonly thinkingIds: ReadonlyArray<string>;
  readonly environmentId: ScopedThreadRef["environmentId"];
}) {
  const navigate = useNavigate();
  const threads = useQuietThreadShells();
  const botHandles = useBotHandles();
  const threadById = new Map(threads.map((thread) => [String(thread.id), thread] as const));
  const thinkingSet = new Set(props.thinkingIds);
  const seen = new Set<string>();
  const uniqueMemberIds = props.memberIds.filter((id) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });

  return (
    <div
      role="navigation"
      aria-label="Subagent members"
      className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-border/60 bg-muted/20 px-4 py-1.5"
    >
      {uniqueMemberIds.map((memberId) => {
        const thread = threadById.get(memberId);
        const rawTitle = thread?.title.trim() ?? "";
        const handle = botHandles.get(memberId) ?? null;
        const label =
          rawTitle && !UNTITLED_THREAD_TITLES.has(rawTitle)
            ? rawTitle
            : (handle ?? memberId.slice(0, 8));
        const status = thread
          ? resolveThreadListRowStatus({ ...thread, lastVisitedAt: undefined })
          : null;
        const needsAttention =
          status === "approval" ||
          status === "input" ||
          status === "action" ||
          status === "request" ||
          status === "failed" ||
          status === "limited";
        const isWorking = thinkingSet.has(memberId) || status === "working";
        const statusLabel = needsAttention ? "Waiting for you" : isWorking ? "Working" : "Idle";
        const targetEnvId = thread?.environmentId ?? props.environmentId;
        const targetThreadId = thread?.id ?? ThreadId.make(memberId);
        return (
          <Tooltip key={memberId}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={`Open ${label} (${statusLabel})`}
                  onClick={() => {
                    void navigate({
                      to: "/$environmentId/$threadId",
                      params: buildThreadRouteParams(scopeThreadRef(targetEnvId, targetThreadId)),
                    });
                  }}
                  className="inline-flex max-w-52 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border/60 bg-background/80 px-2.5 py-1 text-xs text-foreground transition-colors hover:border-border hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
                >
                  <span
                    aria-hidden
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      needsAttention
                        ? "bg-warning"
                        : isWorking
                          ? "bg-success ring-2 ring-success/25"
                          : "bg-muted-foreground/45",
                    )}
                  />
                  <span className="min-w-0 truncate">{label}</span>
                </button>
              }
            />
            <TooltipPopup side="bottom">
              {label} ({statusLabel})
            </TooltipPopup>
          </Tooltip>
        );
      })}
    </div>
  );
}

function Messages(props: {
  readonly messages: ReadonlyArray<J3ChannelMessage>;
  readonly loading: boolean;
  readonly error: string | null;
  readonly thinking: ReadonlyArray<string>;
  readonly botName: (id: string) => string;
  readonly panelRef: ScopedThreadRef;
  readonly onShare: (id: string) => Promise<void>;
}) {
  const { messages, botName, thinking, panelRef } = props;
  // Reversing the column keeps the newest message in view without measuring anything.
  return (
    <div className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col-reverse overflow-y-auto">
      <ol
        aria-live="polite"
        className="chat-composer-lane mx-auto flex w-full max-w-(--chat-content-max-width) flex-col py-6"
      >
        {props.error ? (
          <li role="alert" className="text-sm text-warning-foreground">
            {props.error}
          </li>
        ) : null}
        {messages.length === 0 && !props.loading ? (
          <li className="text-sm text-muted-foreground">
            Everyone here reads what you write, but a bot answers only when you name it. Type{" "}
            <kbd className="font-sans font-medium text-foreground">@name</kbd> to ask one, or{" "}
            <kbd className="font-sans font-medium text-foreground">@!name</kbd> to ask in private.
          </li>
        ) : null}
        {messages.map((message, index) => (
          <Message
            key={message.id}
            message={message}
            botName={botName}
            panelRef={panelRef}
            first={!continues(messages[index - 1], message)}
            onShare={props.onShare}
          />
        ))}
        {thinking.map((id) => (
          <li
            key={id}
            role="status"
            className="mt-5 flex items-center gap-2.5 text-sm text-muted-foreground first:mt-0"
          >
            <BotAvatar id={id} name={botName(id)} />
            <span className="font-medium text-foreground">@{botName(id)}</span>
            <InboxRowMark kind="quiet" activity="working" label={undefined} />
            <span className="sr-only">is working</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

const RUN_GAP_MS = 5 * 60_000;

/** Messages said in one breath share a name and avatar; a pause or a whisper starts anew. */
const continues = (previous: J3ChannelMessage | undefined, message: J3ChannelMessage) =>
  previous !== undefined &&
  previous.senderKind === message.senderKind &&
  previous.senderId === message.senderId &&
  (previous.visibleTo === null) === (message.visibleTo === null) &&
  Date.parse(message.createdAt) - Date.parse(previous.createdAt) < RUN_GAP_MS;

const Message = memo(function Message(props: {
  readonly message: J3ChannelMessage;
  readonly first: boolean;
  readonly botName: (id: string) => string;
  readonly panelRef: ScopedThreadRef;
  readonly onShare: (id: string) => Promise<void>;
}) {
  const { message, first, botName, panelRef } = props;
  const renderedBody = message.body;
  const gap = first ? "mt-5 first:mt-0" : "mt-1.5";
  if (message.senderKind === "system") {
    return <li className={cn("text-center text-xs text-muted-foreground", gap)}>{message.body}</li>;
  }
  const mine = message.senderKind === "user";
  const whispered = message.visibleTo !== null;
  const partner = botName(
    mine ? (message.targetAgentIds[0] ?? message.senderId) : message.senderId,
  );
  const privacy = whispered ? (
    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <EyeOffIcon className="size-3.5" />
      Only you and @{partner}
      <Button size="xs" variant="ghost-muted" onClick={() => void props.onShare(message.id)}>
        Share with the room
      </Button>
    </span>
  ) : null;
  const time = (
    <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
      <RelativeTime timestamp={message.createdAt} />
    </span>
  );
  if (mine) {
    return (
      <li className={cn("flex flex-col items-end gap-1", gap)}>
        {first ? (
          <span className="flex items-baseline gap-2">
            <span className="text-sm font-medium">You</span>
            {time}
          </span>
        ) : null}
        <div
          className={cn(
            "max-w-[min(var(--chat-comfortable-width,46rem),85%)] min-w-0 rounded-2xl px-3 py-2 text-message-foreground",
            whispered ? "border border-dashed border-border" : "bg-message",
          )}
        >
          <ChatMarkdown text={renderedBody} cwd={undefined} threadRef={panelRef} lineBreaks />
        </div>
        {privacy}
      </li>
    );
  }
  const name = botName(message.senderId);
  return (
    <li className={cn("grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-2.5", gap)}>
      {first ? <BotAvatar id={message.senderId} name={name} /> : <span />}
      <div className="flex max-w-(--chat-comfortable-width,46rem) min-w-0 flex-col gap-1">
        {first ? (
          <span className="flex min-h-5 items-baseline gap-2">
            <span className="truncate text-sm font-medium">@{name}</span>
            {time}
          </span>
        ) : null}
        <ChatMarkdown text={renderedBody} cwd={undefined} threadRef={panelRef} />
        {privacy}
      </div>
    </li>
  );
});

/** The chat's right panel, with the plugins that need no project or thread behind them. */
function RoomPanel(props: {
  readonly channelId: string;
  readonly projectId: string | null;
  readonly panelRef: ScopedThreadRef;
  readonly layoutElement: HTMLElement | null;
  readonly open: boolean;
  readonly panelToggleControls: React.ReactNode;
}) {
  const { panelRef, channelId, projectId, open, panelToggleControls } = props;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const panel = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, panelRef),
  );
  const active = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, panelRef),
  );
  const store = useRightPanelStore.getState;
  const maximized = panel.maximized ?? false;
  return (
    <ChatRightPanel
      sheet={false}
      open={open}
      maximized={maximized}
      workspaceLayoutElement={props.layoutElement}
      widthStorageKey="t3code:room-panel-width"
      sheetAnimationDurationMs={0}
      onCloseSheet={() => store().close(panelRef)}
      layoutControls={
        open ? (
          <div className="mr-px flex items-center gap-1">
            <RightPanelMaximizeControl
              maximized={maximized}
              onToggle={() => store().setMaximized(panelRef, !maximized)}
              shortcutLabel={null}
            />
            {panelToggleControls}
          </div>
        ) : null
      }
      keybindings={keybindings}
      getShortcutContext={() => ({
        terminalFocus: false,
        terminalOpen: false,
        previewFocus: false,
        previewOpen: false,
        rightPanelOpen: panel.isOpen,
        isWeb: !isElectron,
        isDesktop: isElectron,
      })}
      surfaces={panel.surfaces}
      environmentId={panelRef.environmentId}
      activeSurfaceId={active?.id ?? null}
      pendingSurfaceIds={NO_IDS}
      previewSessions={NO_RECORDS}
      desktopByTabId={NO_RECORDS}
      terminalLabelsById={NO_LABELS}
      onActivate={(surface) => store().activateSurface(panelRef, surface.id)}
      onCloseSurface={(surface) => store().closeSurface(panelRef, surface.id)}
      onCloseSelectedSurfaces={(surfaces) =>
        store().closeSurfaces(
          panelRef,
          surfaces.map((surface) => surface.id),
        )
      }
      onCloseOtherSurfaces={(surface) => store().closeOtherSurfaces(panelRef, surface.id)}
      onCloseSurfacesToRight={(surface) => store().closeSurfacesToRight(panelRef, surface.id)}
      onCloseAllSurfaces={() => store().closeAllSurfaces(panelRef)}
      onMoveSurfaces={(ids, target) => store().moveSurfaces(panelRef, ids, target)}
      onCopyFilePath={ignore}
      onAddBrowser={ignore}
      onAddBrowserInProfile={ignore}
      onAddTerminal={ignore}
      onAddDiff={ignore}
      onAddFiles={ignore}
      onAddPullRequest={ignore}
      onAddPullRequests={ignore}
      onAddDevice={ignore}
      onAddJ3Plugin={(pluginId) => store().openJ3Plugin(panelRef, pluginId)}
      browserAvailable={false}
      terminalAvailable={false}
      diffAvailable={false}
      filesAvailable={false}
      pullRequestAvailable={false}
      pullRequestsAvailable={false}
      deviceAvailable={false}
    >
      {active?.kind === "j3-plugin" ? (
        <J3PluginSurface
          key={active.pluginId}
          panelRef={panelRef}
          channelId={channelId}
          projectId={projectId}
          pluginId={active.pluginId}
          refUri={active.refUri}
          visible
        />
      ) : null}
    </ChatRightPanel>
  );
}
