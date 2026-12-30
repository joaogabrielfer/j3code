/* oxlint-disable t3code/no-untranslated-copy -- J3 mobile dock copy stays English until its localization pass */
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { InboxIcon, MessageSquareIcon, PanelRightIcon, PlusIcon, SearchIcon } from "~/classicIcons";
import { openCommandPalette } from "~/commandPaletteBus";
import { useSidebar } from "~/components/ui/sidebar";
import { useJ3Workspace } from "~/j3/j3Store";
import { useStartChat } from "~/j3/useStartChat";
import { cn } from "~/lib/utils";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";

const KEYBOARD_HEIGHT_THRESHOLD_PX = 140;
const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.tagName === "TEXTAREA") return true;
  if (target instanceof HTMLInputElement) {
    return !NON_TEXT_INPUT_TYPES.has(target.type);
  }
  return target.closest('[contenteditable="true"], [contenteditable=""]') !== null;
}

function readKeyboardOpen(): boolean {
  if (typeof window === "undefined") return false;
  const viewport = window.visualViewport;
  if (viewport !== null && window.innerHeight - viewport.height > KEYBOARD_HEIGHT_THRESHOLD_PX) {
    return true;
  }
  return (
    window.matchMedia("(pointer: coarse)").matches && isEditableElement(document.activeElement)
  );
}

function useMobileKeyboardOpen(enabled: boolean): boolean {
  const [open, setOpen] = useState(() => (enabled ? readKeyboardOpen() : false));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks external virtual keyboard viewport and focus state
  useEffect(() => {
    if (!enabled) return;

    let frameId: number | null = null;
    const sync = () => {
      setOpen(readKeyboardOpen());
    };
    const scheduleSync = () => {
      if (frameId !== null) window.cancelAnimationFrame(frameId);
      frameId = window.requestAnimationFrame(() => {
        frameId = null;
        sync();
      });
    };

    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", sync);
    window.addEventListener("resize", sync);
    document.addEventListener("focusin", sync);
    document.addEventListener("focusout", scheduleSync);

    return () => {
      if (frameId !== null) window.cancelAnimationFrame(frameId);
      viewport?.removeEventListener("resize", sync);
      window.removeEventListener("resize", sync);
      document.removeEventListener("focusin", sync);
      document.removeEventListener("focusout", scheduleSync);
    };
  }, [enabled]);

  return enabled && open;
}

const DOCK_TAB_CLASS =
  "relative flex size-11 min-h-11 min-w-11 items-center justify-center rounded-full transition-colors active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40";

export function MobileBottomDock(props: {
  readonly activeTab: "chats" | "inbox" | null;
  readonly panelRef: ScopedThreadRef | null;
}) {
  const { isMobile, setOpenMobile } = useSidebar();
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

  if (!isMobile || keyboardOpen || rightPanelOpen) return null;

  const unreadCount = inboxCount + mentionCount;

  const handleOpenChats = () => {
    setOpenMobile(true);
  };

  const handleOpenInbox = () => {
    void navigate({ to: "/inbox" });
  };

  const handleOpenSearch = () => {
    openCommandPalette();
  };

  const handleTogglePanel = () => {
    if (props.panelRef === null) return;
    useRightPanelStore.getState().toggleVisibility(props.panelRef);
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
      className="pointer-events-none fixed inset-x-0 bottom-0 z-42 flex items-center justify-center gap-2.5 px-4 pb-(--mobile-dock-bottom-padding) md:hidden"
    >
      <div className="liquid-glass-pill pointer-events-auto flex h-14 items-center gap-1 rounded-full px-2">
        <button
          type="button"
          aria-label="Chats"
          aria-pressed={props.activeTab === "chats"}
          onClick={handleOpenChats}
          className={cn(
            DOCK_TAB_CLASS,
            props.activeTab === "chats"
              ? "bg-foreground/12 text-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <MessageSquareIcon className="size-5" />
        </button>

        <button
          type="button"
          aria-label={unreadCount > 0 ? `Inbox (${unreadCount} waiting)` : "Inbox"}
          aria-current={props.activeTab === "inbox" ? "page" : undefined}
          onClick={handleOpenInbox}
          className={cn(
            DOCK_TAB_CLASS,
            props.activeTab === "inbox"
              ? "bg-foreground/12 text-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <InboxIcon className="size-5" />
          {unreadCount > 0 ? (
            <span
              aria-hidden
              className="absolute top-1.5 right-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-3xs leading-none font-semibold text-primary-foreground tabular-nums"
            >
              {unreadCount > 99 ? "99+" : unreadCount}
            </span>
          ) : null}
        </button>

        <button
          type="button"
          aria-label="Search"
          onClick={handleOpenSearch}
          className={cn(DOCK_TAB_CLASS, "text-muted-foreground hover:text-foreground")}
        >
          <SearchIcon className="size-5" />
        </button>

        <button
          type="button"
          aria-label="Panel"
          aria-pressed={rightPanelOpen}
          disabled={props.panelRef === null}
          onClick={handleTogglePanel}
          className={cn(
            DOCK_TAB_CLASS,
            rightPanelOpen
              ? "bg-foreground/12 text-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <PanelRightIcon className="size-5" />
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
