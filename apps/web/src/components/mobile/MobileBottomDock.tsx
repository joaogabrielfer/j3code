/* oxlint-disable t3code/no-untranslated-copy -- J3 mobile dock copy stays English until its localization pass */
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import {
  ChartNoAxesColumnIcon,
  InboxIcon,
  MessageSquareIcon,
  PlusIcon,
  SearchIcon,
} from "~/classicIcons";
import { openCommandPalette } from "~/commandPaletteBus";
import { useSidebar } from "~/components/ui/sidebar";
import { useJ3Workspace } from "~/j3/j3Store";
import { useStartChat } from "~/j3/useStartChat";
import { cn } from "~/lib/utils";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";

const KEYBOARD_HEIGHT_THRESHOLD_PX = 180;

function readKeyboardOpen(): boolean {
  if (typeof window === "undefined") return false;
  const viewport = window.visualViewport;
  if (viewport === null) return false;
  return window.innerHeight - viewport.height > KEYBOARD_HEIGHT_THRESHOLD_PX;
}

function useMobileKeyboardOpen(enabled: boolean): boolean {
  const [open, setOpen] = useState(() => (enabled ? readKeyboardOpen() : false));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks external visualViewport height changes for the virtual keyboard
  useEffect(() => {
    if (!enabled) return;

    let frameId: number | null = null;
    const scheduleSync = () => {
      if (frameId !== null) window.cancelAnimationFrame(frameId);
      frameId = window.requestAnimationFrame(() => {
        frameId = null;
        setOpen(readKeyboardOpen());
      });
    };

    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", scheduleSync);
    window.addEventListener("resize", scheduleSync);
    scheduleSync();

    return () => {
      if (frameId !== null) window.cancelAnimationFrame(frameId);
      viewport?.removeEventListener("resize", scheduleSync);
      window.removeEventListener("resize", scheduleSync);
    };
  }, [enabled]);

  return enabled && open;
}

const DOCK_TAB_CLASS =
  "relative flex h-full min-w-14 flex-col items-center justify-center gap-0.5 rounded-full px-2.5 transition-[background-color,color,transform,box-shadow] duration-150 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-35";

const DOCK_TAB_ACTIVE_CLASS =
  "bg-white/75 text-foreground shadow-sm ring-1 ring-black/5 dark:bg-white/15 dark:ring-white/20";

const DOCK_TAB_INACTIVE_CLASS = "text-foreground/65 hover:text-foreground";

export function MobileBottomDock(props: {
  readonly activeTab: "chats" | "inbox" | "usage" | null;
  readonly panelRef: ScopedThreadRef | null;
}) {
  const { isMobile, openMobile, setOpenMobile } = useSidebar();
  const navigate = useNavigate();
  const startChat = useStartChat();
  const [startingChat, setStartingChat] = useState(false);

  const keyboardOpen = useMobileKeyboardOpen(isMobile);
  const inboxCount = useJ3Workspace((state) => state.workspace.inbox.length);
  const mentionCount = useJ3Workspace((state) =>
    state.workspace.rooms.reduce((sum, room) => sum + (room.mentionCount ?? 0), 0),
  );
  const rightPanelOpen = useRightPanelStore((state) =>
    props.panelRef === null
      ? false
      : selectThreadRightPanelState(state.byThreadKey, props.panelRef).isOpen,
  );

  if (!isMobile || openMobile || keyboardOpen || rightPanelOpen) return null;

  const unreadCount = inboxCount + mentionCount;

  const handleOpenChats = () => {
    setOpenMobile(true);
  };

  const handleOpenInbox = () => {
    void navigate({ to: "/inbox" });
  };

  const handleOpenUsage = () => {
    void navigate({ to: "/usage" });
  };

  const handleOpenSearch = () => {
    openCommandPalette();
  };

  const handleNewChat = async () => {
    if (startingChat) return;
    setStartingChat(true);
    await startChat("chat").catch(() => undefined);
    setStartingChat(false);
  };

  return (
    <nav
      aria-label="Mobile navigation"
      className="pointer-events-none fixed inset-x-0 bottom-0 z-42 flex items-center justify-center gap-2.5 px-3 pb-(--mobile-dock-bottom-padding) md:hidden"
    >
      <div className="liquid-glass-pill pointer-events-auto flex h-14 items-center gap-0.5 rounded-full p-1">
        <button
          type="button"
          aria-label="Chats"
          aria-pressed={props.activeTab === "chats"}
          onClick={handleOpenChats}
          className={cn(
            DOCK_TAB_CLASS,
            props.activeTab === "chats" ? DOCK_TAB_ACTIVE_CLASS : DOCK_TAB_INACTIVE_CLASS,
          )}
        >
          <MessageSquareIcon className="size-4.5" />
          <span className="text-3xs leading-none font-medium">Chats</span>
        </button>

        <button
          type="button"
          aria-label={unreadCount > 0 ? `Inbox (${unreadCount} waiting)` : "Inbox"}
          aria-current={props.activeTab === "inbox" ? "page" : undefined}
          onClick={handleOpenInbox}
          className={cn(
            DOCK_TAB_CLASS,
            props.activeTab === "inbox" ? DOCK_TAB_ACTIVE_CLASS : DOCK_TAB_INACTIVE_CLASS,
          )}
        >
          <span className="relative flex items-center justify-center">
            <InboxIcon className="size-4.5" />
            {unreadCount > 0 ? (
              <span
                aria-hidden
                className="absolute -top-1.5 -right-2.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-3xs leading-none font-semibold text-primary-foreground tabular-nums"
              >
                {unreadCount > 99 ? "99+" : unreadCount}
              </span>
            ) : null}
          </span>
          <span className="text-3xs leading-none font-medium">Inbox</span>
        </button>

        <button
          type="button"
          aria-label="Usage"
          aria-current={props.activeTab === "usage" ? "page" : undefined}
          onClick={handleOpenUsage}
          className={cn(
            DOCK_TAB_CLASS,
            props.activeTab === "usage" ? DOCK_TAB_ACTIVE_CLASS : DOCK_TAB_INACTIVE_CLASS,
          )}
        >
          <ChartNoAxesColumnIcon className="size-4.5" />
          <span className="text-3xs leading-none font-medium">Usage</span>
        </button>

        <button
          type="button"
          aria-label="Search"
          onClick={handleOpenSearch}
          className={cn(DOCK_TAB_CLASS, DOCK_TAB_INACTIVE_CLASS)}
        >
          <SearchIcon className="size-4.5" />
          <span className="text-3xs leading-none font-medium">Search</span>
        </button>
      </div>

      <button
        type="button"
        aria-label="New chat"
        disabled={startingChat}
        onClick={() => void handleNewChat()}
        className="liquid-glass-pill pointer-events-auto flex size-14 shrink-0 items-center justify-center rounded-full text-foreground transition-transform active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50"
      >
        <PlusIcon className="size-6" />
      </button>
    </nav>
  );
}
