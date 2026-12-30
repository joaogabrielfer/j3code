import { useEffect } from "react";

import { isCommandPaletteOpen, openCommandPalette } from "~/commandPaletteBus";
import { useSidebarMobile } from "~/components/ui/sidebar";

const RIGHT_SWIPE_MIN_DX = 56;
const RIGHT_SWIPE_MAX_DY = 42;
const RIGHT_SWIPE_EDGE_GUARD = 16;

const DOWN_SWIPE_MIN_DY = 58;
const DOWN_SWIPE_MAX_DX = 40;
const DOWN_SWIPE_TOP_HEADER_ZONE = 110;
const DOWN_SWIPE_TOP_VIEWPORT_RATIO = 0.25;

const SHARED_IGNORE_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [data-infinite-canvas], input, textarea, [contenteditable="true"], [contenteditable=""], [role="slider"]';
const RIGHT_SWIPE_IGNORE_SELECTOR = `${SHARED_IGNORE_SELECTOR}, pre, code`;

interface GestureStart {
  readonly x: number;
  readonly y: number;
  readonly allowRight: boolean;
  readonly allowDown: boolean;
}

function isScrollableAncestorAtTop(target: Element, boundary: Element): boolean {
  let current: Element | null = target;
  while (current !== null && current !== boundary) {
    if (current instanceof HTMLElement && current.scrollHeight > current.clientHeight) {
      const { overflowY } = getComputedStyle(current);
      if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
        return current.scrollTop <= 0;
      }
    }
    current = current.parentElement;
  }
  return window.scrollY <= 0;
}

/**
 * Mobile workspace touch gestures:
 * - Swipe right (away from the OS back-swipe edge) opens the sidebar drawer.
 * - Swipe down from the top header zone (or upper 25% when scrolled to top) opens the Command Palette.
 */
export function useMobileGestures(): void {
  const { isMobile, setOpenMobile } = useSidebarMobile();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- passive document touch listeners drive mobile drawer and command palette gestures
  useEffect(() => {
    if (!isMobile) return;

    let gesture: GestureStart | null = null;

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1 || isCommandPaletteOpen()) {
        gesture = null;
        return;
      }
      const target = event.target;
      if (!(target instanceof Element)) {
        gesture = null;
        return;
      }
      const workspace = target.closest('[data-slot="sidebar-inset"]');
      if (workspace === null || target.closest(SHARED_IGNORE_SELECTOR) !== null) {
        gesture = null;
        return;
      }
      const touch = event.touches[0];
      if (!touch) {
        gesture = null;
        return;
      }
      const allowRight =
        touch.clientX > RIGHT_SWIPE_EDGE_GUARD &&
        target.closest(RIGHT_SWIPE_IGNORE_SELECTOR) === null;
      const inTopZone = touch.clientY < DOWN_SWIPE_TOP_HEADER_ZONE;
      const inUpperQuarterAtTop =
        touch.clientY < window.innerHeight * DOWN_SWIPE_TOP_VIEWPORT_RATIO &&
        isScrollableAncestorAtTop(target, workspace);

      const allowDown = inTopZone || inUpperQuarterAtTop;
      if (!allowRight && !allowDown) {
        gesture = null;
        return;
      }
      gesture = {
        x: touch.clientX,
        y: touch.clientY,
        allowRight,
        allowDown,
      };
    };

    const onTouchEnd = (event: TouchEvent) => {
      const start = gesture;
      gesture = null;
      if (start === null || event.changedTouches.length !== 1 || isCommandPaletteOpen()) return;
      const touch = event.changedTouches[0];
      if (!touch) return;
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;

      if (start.allowRight && dx > RIGHT_SWIPE_MIN_DX && Math.abs(dy) < RIGHT_SWIPE_MAX_DY) {
        setOpenMobile(true);
        return;
      }
      if (start.allowDown && dy > DOWN_SWIPE_MIN_DY && Math.abs(dx) < DOWN_SWIPE_MAX_DX) {
        openCommandPalette();
      }
    };

    const onTouchCancel = () => {
      gesture = null;
    };

    document.addEventListener("touchstart", onTouchStart, { passive: true });
    document.addEventListener("touchend", onTouchEnd, { passive: true });
    document.addEventListener("touchcancel", onTouchCancel, { passive: true });

    return () => {
      document.removeEventListener("touchstart", onTouchStart);
      document.removeEventListener("touchend", onTouchEnd);
      document.removeEventListener("touchcancel", onTouchCancel);
    };
  }, [isMobile, setOpenMobile]);
}
