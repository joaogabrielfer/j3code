/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import { useAtomValue } from "@effect/atom-react";
import type { J3ChannelMessage, ScopedThreadRef } from "@t3tools/contracts";
import { ThreadId } from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import {
  AtSignIcon,
  EyeOffIcon,
  HashIcon,
  MoreHorizontalIcon,
  PanelRightIcon,
  PencilIcon,
  Trash2Icon,
  UsersIcon,
} from "~/classicIcons";
import { ChatRightPanel } from "../../components/chat/ChatRightPanel";
import ChatMarkdown from "../../components/ChatMarkdown";
import { RelativeTime } from "../../components/RelativeTime";
import { InboxRowMark } from "../../components/sidebar/SidebarThreadRow";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { SidebarInset } from "../../components/ui/sidebar";
import { Toggle } from "../../components/ui/toggle";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import {
  selectActiveRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../../rightPanelStore";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { buildThreadRouteParams } from "../../threadRoutes";
import { j3Api } from "../j3Api";
import { runJ3, useJ3Workspace } from "../j3Store";
import { J3PluginSurface } from "../plugins/J3PluginSurface";
import { ShelfBar } from "../ShelfBar";
import { roomName } from "../roomName";
import { useBotHandle } from "../useBots";
import { useJ3Query } from "../useJ3Query";
import { BotAvatar } from "./BotAvatar";
import { RoomComposer } from "./RoomComposer";

const IDLE_MS = 5_000;
const BUSY_MS = 1_500;
const NO_IDS: ReadonlySet<string> = new Set();
const NO_RECORDS = {};
const NO_LABELS: ReadonlyMap<string, string> = new Map();
const ignore = () => undefined;

export function RoomView(props: { readonly channelId: string }) {
  const { channelId } = props;
  const status = useJ3Workspace((state) => state.status);
  const room = useJ3Workspace((state) =>
    state.workspace.rooms.find((candidate) => candidate.channel.id === channelId),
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
  const [renaming, setRenaming] = useState(false);
  const panel = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, panelRef),
  );
  const thinking = room.thinkingBotIds;
  const messages = useJ3Query(channel.id, () => j3Api.listChannelMessages(channel.id), {
    visible: true,
    everyMs: thinking.length > 0 ? BUSY_MS : IDLE_MS,
  });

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

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div ref={setLayoutElement} className="flex min-h-0 min-w-0 flex-1">
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-col bg-background",
            panel.isOpen && panel.maximized ? "w-0 flex-none overflow-hidden" : "flex-1",
          )}
        >
          <WorkspacePageHeader
            electron={isElectron}
            reserveNativeControls={isElectron && !panel.isOpen}
          >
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
            <div className="ms-auto flex items-center gap-1 [-webkit-app-region:no-drag]">
              <Menu>
                <MenuTrigger render={<Button size="xs" variant="ghost-muted" />}>
                  <UsersIcon />
                  {room.botIds.length}
                </MenuTrigger>
                <MenuPopup align="end">
                  {room.botIds.map((id) => (
                    <MenuItem
                      key={id}
                      render={
                        <Link
                          to="/$environmentId/$threadId"
                          params={buildThreadRouteParams({
                            environmentId: panelRef.environmentId,
                            threadId: ThreadId.make(id),
                          })}
                        />
                      }
                    >
                      <AtSignIcon />
                      {botName(id)}
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
              <Menu>
                <MenuTrigger
                  render={<Button size="icon-xs" variant="ghost-muted" aria-label="Room actions" />}
                >
                  <MoreHorizontalIcon />
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuItem onClick={() => setRenaming(true)}>
                    <PencilIcon />
                    Rename
                  </MenuItem>
                  <MenuItem variant="destructive" onClick={() => void remove()}>
                    <Trash2Icon />
                    Delete room and its messages
                  </MenuItem>
                </MenuPopup>
              </Menu>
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
          </WorkspacePageHeader>
          <ShelfBar channelId={channel.id} panelRef={panelRef} />
          <Messages
            messages={messages.data ?? []}
            loading={messages.loading}
            error={messages.error}
            thinking={thinking}
            botName={botName}
            panelRef={panelRef}
            onShare={async (id) => {
              await runJ3("Could not share the message", () => j3Api.broadcastWhisper(id));
              await messages.reload();
            }}
          />
          <RoomComposer
            key={channel.id}
            environmentId={panelRef.environmentId}
            room={room}
            onSent={messages.reload}
          />
        </div>
        {panel.isOpen ? (
          <RoomPanel channelId={channel.id} panelRef={panelRef} layoutElement={layoutElement} />
        ) : null}
      </div>
    </SidebarInset>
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
  const bots = useJ3Workspace((state) => state.workspace.bots);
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
            <kbd className="font-sans font-medium text-foreground">@name!</kbd> to ask in private.
          </li>
        ) : null}
        {messages.map((message, index) => (
          <Message
            key={message.id}
            message={message}
            botName={botName}
            bots={bots}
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

const MENTION_RE = /(^|[\s([{'"`])(@([a-z0-9][a-z0-9_-]*)(!?))/gi;

/** Turns @bot / @bot! mentions outside code spans into clickable thread links. */
function linkifyRoomMentions(
  body: string,
  bots: ReadonlyArray<{ readonly id: string; readonly name: string }>,
  environmentId: string,
): string {
  if (!body.includes("@")) return body;
  const byHandle = new Map(bots.map((bot) => [bot.name.toLowerCase(), bot.id]));
  // Split on fenced code blocks and inline code spans so code stays untouched.
  const parts = body.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return parts
    .map((segment, index) => {
      if (index % 2 === 1) return segment;
      return segment.replace(MENTION_RE, (full, prefix: string, token: string, handle: string) => {
        const lower = handle.toLowerCase();
        if (lower === "all") return `${prefix}**${token}**`;
        const botId = byHandle.get(lower);
        if (!botId) return full;
        return `${prefix}[${token}](t3-thread://v2/${encodeURIComponent(environmentId)}/${encodeURIComponent(botId)})`;
      });
    })
    .join("");
}

function Message(props: {
  readonly message: J3ChannelMessage;
  readonly first: boolean;
  readonly botName: (id: string) => string;
  readonly bots: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly panelRef: ScopedThreadRef;
  readonly onShare: (id: string) => Promise<void>;
}) {
  const { message, first, botName, bots, panelRef } = props;
  const renderedBody = linkifyRoomMentions(message.body, bots, panelRef.environmentId);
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
}

/** The chat's right panel, with the plugins that need no project or thread behind them. */
function RoomPanel(props: {
  readonly channelId: string;
  readonly panelRef: ScopedThreadRef;
  readonly layoutElement: HTMLElement | null;
}) {
  const { panelRef, channelId } = props;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const panel = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, panelRef),
  );
  const active = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, panelRef),
  );
  const store = useRightPanelStore.getState;
  return (
    <ChatRightPanel
      sheet={false}
      open
      maximized={panel.maximized ?? false}
      workspaceLayoutElement={props.layoutElement}
      widthStorageKey="t3code:room-panel-width"
      sheetAnimationDurationMs={0}
      onCloseSheet={() => store().close(panelRef)}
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
          pluginId={active.pluginId}
          refUri={active.refUri}
          visible
        />
      ) : null}
    </ChatRightPanel>
  );
}
