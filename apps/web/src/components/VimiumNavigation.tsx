import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { isCommandPaletteOpen } from "../commandPaletteBus";
import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "./chat/composerFocusRedirect";
import { isEditableFocused } from "../lib/editableFocus";
import { isBrowserSurfaceFocused } from "../lib/previewFocus";
import { isTerminalFocused } from "../lib/terminalFocus";
import { isModelPickerOpen } from "../modelPickerVisibility";

const HINT_CHARS = "sadfjklewcmpgh";
const THREAD_NUMBER_CHARS = "123456789";
const ALL_HINT_INPUT_CHARS = HINT_CHARS + THREAD_NUMBER_CHARS;
const GG_TIMEOUT_MS = 600;

// Critically-smooth browser-Vimium scroll physics (subpixel accumulator + exponential smoothing).
const HOLD_TARGET_SPEED = 1150; // px/s while holding j/k
const HOLD_ACCEL_TAU_MS = 75; // how fast velocity ramps up on hold
const RELEASE_DECEL_TAU_MS = 65; // silky coast after releasing j/k
const TAP_IMPULSE_VELOCITY = 1100; // immediate glide velocity on a quick tap
const ANIMATED_JUMP_MS = 220;

interface HintTarget {
  readonly code: string;
  readonly element: HTMLElement;
  readonly top: number;
  readonly left: number;
  readonly isThread?: boolean;
}

interface HintSession {
  readonly mode: "click" | "middle";
  readonly targets: readonly HintTarget[];
  readonly typed: string;
}

function generateHintCodes(count: number): string[] {
  if (count <= 0) return [];
  const chars = HINT_CHARS;
  const base = chars.length;
  if (count <= base) {
    return Array.from({ length: count }, (_, i) => chars[i]!);
  }
  const codes: string[] = [];
  for (let i = 0; i < base && codes.length < count; i++) {
    for (let j = 0; j < base && codes.length < count; j++) {
      codes.push(`${chars[i]}${chars[j]}`);
    }
  }
  return codes;
}

function isClippedByAncestor(el: HTMLElement, cx: number, cy: number): boolean {
  let parent = el.parentElement;
  while (parent && parent !== document.body && parent !== document.documentElement) {
    const style = window.getComputedStyle(parent);
    if (
      style.overflowX === "hidden" ||
      style.overflowY === "hidden" ||
      style.overflowX === "auto" ||
      style.overflowY === "auto" ||
      style.overflowX === "scroll" ||
      style.overflowY === "scroll" ||
      style.overflowX === "clip" ||
      style.overflowY === "clip"
    ) {
      const r = parent.getBoundingClientRect();
      if (cx < r.left || cx > r.right || cy < r.top || cy > r.bottom) {
        return true;
      }
    }
    parent = parent.parentElement;
  }
  return false;
}

function isElementVisibleForHint(
  el: HTMLElement,
  vw: number,
  vh: number,
  inShadowDom: boolean,
): DOMRect | null {
  if (el.closest('[inert], [aria-hidden="true"]')) return null;
  if (el.hasAttribute("aria-roledescription") || el.hasAttribute("data-resize-handle")) {
    return null;
  }

  const style = window.getComputedStyle(el);
  if (
    style.display === "none" ||
    style.visibility === "hidden" ||
    style.pointerEvents === "none" ||
    Number.parseFloat(style.opacity) < 0.35
  ) {
    return null;
  }

  const rect = el.getBoundingClientRect();
  if (rect.width < 16 || rect.height < 16) return null;
  if (rect.bottom <= 6 || rect.right <= 6 || rect.top >= vh - 6 || rect.left >= vw - 6) {
    return null;
  }

  const cx = Math.max(1, Math.min(vw - 2, rect.left + rect.width / 2));
  const cy = Math.max(1, Math.min(vh - 2, rect.top + rect.height / 2));

  if (!inShadowDom) {
    if (isClippedByAncestor(el, cx, cy)) return null;
    const hit = document.elementFromPoint(cx, cy);
    if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) {
      return null;
    }
  }

  return rect;
}

function collectShadowFileTreeItems(root: Document | ShadowRoot, out: HTMLElement[]) {
  for (const node of root.querySelectorAll<HTMLElement>("[data-item-path]")) {
    out.push(node);
  }
  for (const host of root.querySelectorAll<HTMLElement>("*")) {
    if (host.shadowRoot) {
      collectShadowFileTreeItems(host.shadowRoot, out);
    }
  }
}

function isSidebarItemRow(row: HTMLElement): boolean {
  const id = row.getAttribute("data-sidebar-row") ?? "";
  if (id.length === 0) return false;
  if (id.startsWith("shelf:") || id.startsWith("folder:") || id.startsWith("group:")) return false;
  if (id.endsWith(":more")) return false;
  if (row.hasAttribute("aria-expanded") || row.hasAttribute("data-project-folder")) return false;
  if (id.startsWith("j3:")) {
    return /^j3:(room|archived|daemon):[^:]+$/.test(id);
  }
  return true;
}

function isActiveSidebarRow(row: HTMLElement): boolean {
  if (row.getAttribute("aria-current") === "page" || row.getAttribute("data-active") === "true") {
    return true;
  }
  if (!(row instanceof HTMLAnchorElement) || !row.matches("a[href]")) return false;
  const url = new URL(row.href, window.location.origin);
  return url.pathname.startsWith("/rooms/") && url.pathname === window.location.pathname;
}

function collectHintTargets(): HintTarget[] {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const seenBuckets = new Set<string>();
  const tryBucket = (left: number, top: number) => {
    const bucket = `${Math.round(left / 26)}:${Math.round(top / 20)}`;
    if (seenBuckets.has(bucket)) return false;
    seenBuckets.add(bucket);
    return true;
  };

  // 1. Sidebar threads first: sequential 1..9 in visual top-to-bottom order.
  const threadTargets: { element: HTMLElement; top: number; left: number }[] = [];
  for (const row of document.querySelectorAll<HTMLElement>("[data-sidebar-row]")) {
    if (!isSidebarItemRow(row)) continue;
    const rect = isElementVisibleForHint(row, vw, vh, false);
    if (!rect) continue;
    const top = Math.max(2, Math.min(vh - 20, Math.round(rect.top + 4)));
    const left = Math.max(2, Math.min(vw - 28, Math.round(rect.left + 4)));
    if (!tryBucket(left, top)) continue;
    threadTargets.push({ element: row, top, left });
  }
  threadTargets.sort((a, b) => a.top - b.top);

  const numberedThreads: HintTarget[] = [];
  const overflowThreads: { element: HTMLElement; top: number; left: number; isThread: true }[] = [];
  threadTargets.forEach((item, index) => {
    if (index < THREAD_NUMBER_CHARS.length) {
      numberedThreads.push({
        code: THREAD_NUMBER_CHARS[index]!,
        element: item.element,
        top: item.top,
        left: item.left,
        isThread: true,
      });
    } else {
      overflowThreads.push({ ...item, isThread: true });
    }
  });

  // 2. Focused, high-value interactive targets (no clutter from tiny inline message/composer icons).
  const otherCandidates: { element: HTMLElement; inShadowDom: boolean }[] = [];
  const curatedSelector = [
    "a[href]",
    '[role="tab"]:not([aria-disabled="true"])',
    "[data-surface-subheader] button:not([disabled])",
    "[data-chat-header] button:not([disabled])",
    '[data-chat-composer-form] .composer-tiptap[contenteditable="true"]',
    'input[role="searchbox"]:not([disabled])',
  ].join(",");

  for (const node of document.querySelectorAll<HTMLElement>(curatedSelector)) {
    // Skip sidebar rows themselves and nested controls inside sidebar rows or links.
    if (node.matches("[data-sidebar-row]")) continue;
    if (node.parentElement?.closest("[data-sidebar-row], a[href]")) continue;
    otherCandidates.push({ element: node, inShadowDom: false });
  }

  // Also include visible Pierre File Explorer items (in shadow DOM).
  const treeItems: HTMLElement[] = [];
  collectShadowFileTreeItems(document, treeItems);
  for (const item of treeItems) {
    otherCandidates.push({ element: item, inShadowDom: true });
  }

  const otherVisible: { element: HTMLElement; top: number; left: number; isThread?: boolean }[] = [
    ...overflowThreads,
  ];
  for (const { element, inShadowDom } of otherCandidates) {
    const rect = isElementVisibleForHint(element, vw, vh, inShadowDom);
    if (!rect) continue;
    const top = Math.max(2, Math.min(vh - 20, Math.round(rect.top)));
    const left = Math.max(2, Math.min(vw - 28, Math.round(rect.left)));
    if (!tryBucket(left, top)) continue;
    otherVisible.push({ element, top, left });
    if (otherVisible.length >= HINT_CHARS.length * HINT_CHARS.length) break;
  }

  const letterCodes = generateHintCodes(otherVisible.length);
  const letterTargets: HintTarget[] = otherVisible.map((item, index) => ({
    code: letterCodes[index]!,
    element: item.element,
    top: item.top,
    left: item.left,
    ...(item.isThread ? { isThread: true } : {}),
  }));

  return [...numberedThreads, ...letterTargets];
}

function isScrollable(el: HTMLElement): boolean {
  if (el.scrollHeight <= el.clientHeight + 2) return false;
  const overflowY = window.getComputedStyle(el).overflowY;
  return overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay";
}

function findActiveScrollContainer(): HTMLElement | null {
  const active = document.activeElement;
  if (
    active instanceof HTMLElement &&
    active !== document.body &&
    active !== document.documentElement
  ) {
    let cursor: HTMLElement | null = active;
    while (cursor && cursor !== document.body) {
      if (isScrollable(cursor)) return cursor;
      cursor = cursor.parentElement;
    }
  }

  const preferredSelectors = [
    "[data-settings-page-scroll]",
    ".messages-timeline-scroll",
    '[data-workspace-area="conversation"] [data-slot="scroll-area-viewport"]',
    '[data-slot="scroll-area-viewport"]',
  ];
  for (const selector of preferredSelectors) {
    for (const candidate of document.querySelectorAll<HTMLElement>(selector)) {
      if (candidate.closest("[inert]")) continue;
      if (candidate.getBoundingClientRect().width < 40) continue;
      if (isScrollable(candidate)) return candidate;
    }
  }

  return document.scrollingElement instanceof HTMLElement ? document.scrollingElement : null;
}

function hasBlockingOverlay(): boolean {
  if (isCommandPaletteOpen()) return true;
  if (isModelPickerOpen(document)) return true;
  return document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) !== null;
}

function focusChatComposer(): boolean {
  const composer = document.querySelector<HTMLElement>(
    '[data-chat-composer-form] .composer-tiptap[contenteditable="true"], [data-chat-composer-form] [contenteditable="true"], [data-chat-composer-form] textarea',
  );
  if (!composer) return false;
  composer.focus();
  return true;
}

function stepSidebarThread(delta: 1 | -1, suppressComposerAutoFocus: () => void): boolean {
  const rows = [...document.querySelectorAll<HTMLElement>("[data-sidebar-row]")].filter(
    (row) => isSidebarItemRow(row) && row.getBoundingClientRect().height > 0,
  );
  if (rows.length === 0) return false;
  const activeIndex = rows.findIndex(isActiveSidebarRow);
  const nextIndex =
    activeIndex === -1
      ? delta > 0
        ? 0
        : rows.length - 1
      : Math.max(0, Math.min(rows.length - 1, activeIndex + delta));
  const target = rows[nextIndex];
  if (!target || nextIndex === activeIndex) return false;
  suppressComposerAutoFocus();
  target.click();
  target.scrollIntoView({ block: "nearest" });
  return true;
}

function stepRightPanelTab(delta: 1 | -1): boolean {
  const tabs = [...document.querySelectorAll<HTMLElement>('[role="tablist"] [role="tab"]')].filter(
    (tab) => tab.getBoundingClientRect().width > 0 && !tab.closest("[inert]"),
  );
  if (tabs.length >= 2) {
    const currentIndex = tabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
    if (currentIndex !== -1) {
      const next = tabs[(currentIndex + delta + tabs.length) % tabs.length];
      if (next) {
        next.click();
        return true;
      }
    }
  }
  if (delta < 0) {
    const backButton = document.querySelector<HTMLButtonElement>(
      '[data-surface-subheader] button[aria-label="Back"]',
    );
    if (backButton && backButton.getBoundingClientRect().width > 0) {
      backButton.click();
      return true;
    }
  }
  return false;
}

function activateHintTarget(
  target: HintTarget,
  mode: "click" | "middle",
  suppressComposerAutoFocus: () => void,
) {
  const el = target.element;
  if (mode === "middle") {
    el.dispatchEvent(
      new MouseEvent("auxclick", {
        button: 1,
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
    return;
  }
  if (target.isThread) {
    suppressComposerAutoFocus();
  }
  const tag = el.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea" || el.isContentEditable) {
    el.focus();
    return;
  }
  el.focus({ preventScroll: true });
  el.click();
}

/**
 * Unified, subpixel-accurate rAF smooth scroll engine (bypasses CSS scroll-behavior: smooth
 * via scrollTo({ behavior: "instant" }) so frames never fight browser easing).
 * - j/k tap or hold: single continuous exponential velocity curve (zero tap->hold stutter)
 * - d/u and gg/G: smooth cubic ease-out jump
 */
function createSmoothScroller() {
  let rafId: number | null = null;
  let lastTs = 0;

  let scroller: HTMLElement | null = null;
  let scrollPos = 0;
  let velocity = 0; // px/s
  let heldDir: -1 | 0 | 1 = 0;

  // One-shot jump animation (for d/u, gg/G)
  let animStartTop = 0;
  let animTargetTop = 0;
  let animStartedAt = 0;
  let animDuration = 0;

  const stop = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    scroller = null;
    velocity = 0;
    heldDir = 0;
    animDuration = 0;
    lastTs = 0;
  };

  const applyScroll = (el: HTMLElement, top: number) => {
    el.scrollTo({ top, behavior: "instant" });
  };

  const tick = (now: number) => {
    const el = scroller;
    if (!el || !el.isConnected) {
      stop();
      return;
    }
    const dt = lastTs === 0 ? 16 : Math.min(40, Math.max(1, now - lastTs));
    lastTs = now;
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);

    // 1. One-shot animated jump (d/u, gg/G)
    if (animDuration > 0) {
      const t = Math.max(0, Math.min(1, (now - animStartedAt) / animDuration));
      const eased = 1 - (1 - t) * (1 - t) * (1 - t);
      scrollPos = animStartTop + (animTargetTop - animStartTop) * eased;
      applyScroll(el, scrollPos);
      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        animDuration = 0;
        rafId = null;
        lastTs = 0;
      }
      return;
    }

    // 2. Continuous velocity glide (j/k tap + hold + release coast)
    if (heldDir !== 0) {
      const targetVel = heldDir * HOLD_TARGET_SPEED;
      const alpha = 1 - Math.exp(-dt / HOLD_ACCEL_TAU_MS);
      velocity += (targetVel - velocity) * alpha;
    } else {
      velocity *= Math.exp(-dt / RELEASE_DECEL_TAU_MS);
    }

    scrollPos = Math.max(0, Math.min(maxScroll, scrollPos + (velocity * dt) / 1000));
    applyScroll(el, scrollPos);

    // Stop cleanly once coast velocity is negligible or hit boundary while not holding.
    const hitEdge = (scrollPos <= 0 && velocity < 0) || (scrollPos >= maxScroll && velocity > 0);
    if (heldDir === 0 && (Math.abs(velocity) < 12 || hitEdge)) {
      velocity = 0;
      rafId = null;
      lastTs = 0;
      return;
    }

    rafId = requestAnimationFrame(tick);
  };

  const ensureRunning = () => {
    if (rafId === null) {
      lastTs = 0;
      rafId = requestAnimationFrame(tick);
    }
  };

  const startHold = (key: "j" | "k", target: HTMLElement) => {
    const dir: 1 | -1 = key === "j" ? 1 : -1;
    if (scroller !== target || rafId === null) {
      scroller = target;
      scrollPos = target.scrollTop;
    }
    animDuration = 0;
    heldDir = dir;
    // Give an immediate responsive kick if starting from rest or reversing direction.
    if (velocity * dir < TAP_IMPULSE_VELOCITY * 0.55) {
      velocity = dir * TAP_IMPULSE_VELOCITY * 0.65;
    }
    ensureRunning();
  };

  const endHold = (key: "j" | "k") => {
    const dir: 1 | -1 = key === "j" ? 1 : -1;
    if (heldDir === dir) {
      heldDir = 0;
    }
  };

  const animateBy = (target: HTMLElement, deltaPx: number, durationMs = ANIMATED_JUMP_MS) => {
    const now = performance.now();
    const baseTarget = scroller === target && animDuration > 0 ? animTargetTop : target.scrollTop;
    const maxScroll = Math.max(0, target.scrollHeight - target.clientHeight);
    scroller = target;
    heldDir = 0;
    velocity = 0;
    animStartTop = target.scrollTop;
    animTargetTop = Math.max(0, Math.min(maxScroll, baseTarget + deltaPx));
    animStartedAt = now;
    animDuration = durationMs;
    ensureRunning();
  };

  const animateTo = (target: HTMLElement, targetTop: number, durationMs = ANIMATED_JUMP_MS) => {
    const now = performance.now();
    const maxScroll = Math.max(0, target.scrollHeight - target.clientHeight);
    scroller = target;
    heldDir = 0;
    velocity = 0;
    animStartTop = target.scrollTop;
    animTargetTop = Math.max(0, Math.min(maxScroll, targetTop));
    animStartedAt = now;
    animDuration = durationMs;
    ensureRunning();
  };

  return { startHold, endHold, animateBy, animateTo, stop };
}

/** Vimium-style keyboard navigation: j/k scroll, f/F hints, i compose, J/K sidebar, H/L tabs. */
export function VimiumNavigation() {
  const [hints, setHints] = useState<HintSession | null>(null);
  const readHints = useEffectEvent(() => hints);
  const gPressedAtRef = useRef<number>(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the global keyboard listener and DOM mode attribute while mounted
  useLayoutEffect(() => {
    const scrollerCtrl = createSmoothScroller();
    const closeHints = () => setHints(null);
    let suppressAutoFocusUntil = 0;

    const suppressComposerAutoFocus = () => {
      suppressAutoFocusUntil = performance.now() + 300;
      const blurIfEditable = () => {
        if (performance.now() > suppressAutoFocusUntil) return;
        const active = document.activeElement;
        if (active instanceof HTMLElement && isEditableFocused(active)) {
          active.blur();
        }
      };
      requestAnimationFrame(() => {
        blurIfEditable();
        requestAnimationFrame(blurIfEditable);
      });
    };

    const syncModeAttribute = () => {
      const mode =
        readHints() !== null
          ? "hints"
          : isEditableFocused(document.activeElement)
            ? "insert"
            : "normal";
      document.documentElement.dataset.vimiumMode = mode;
    };
    syncModeAttribute();

    const onFocusIn = (event: FocusEvent) => {
      if (
        performance.now() <= suppressAutoFocusUntil &&
        event.target instanceof HTMLElement &&
        isEditableFocused(event.target)
      ) {
        event.target.blur();
        syncModeAttribute();
        return;
      }
      syncModeAttribute();
    };

    const onFocusOut = () => {
      requestAnimationFrame(syncModeAttribute);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      // 1. Active hint mode intercepts keys in capture phase.
      const currentHints = readHints();
      if (currentHints !== null) {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation();
          closeHints();
          return;
        }
        if (event.key === "Backspace") {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation();
          setHints((prev) => (prev ? { ...prev, typed: prev.typed.slice(0, -1) } : null));
          return;
        }
        if (event.ctrlKey || event.metaKey || event.altKey || event.key.length !== 1) return;
        const ch = event.key.toLowerCase();
        if (!ALL_HINT_INPUT_CHARS.includes(ch)) {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation();
          closeHints();
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const nextTyped = currentHints.typed + ch;
        const exact = currentHints.targets.find((t) => t.code === nextTyped);
        if (exact) {
          const mode = currentHints.mode;
          closeHints();
          activateHintTarget(exact, mode, suppressComposerAutoFocus);
          return;
        }
        const remaining = currentHints.targets.filter((t) => t.code.startsWith(nextTyped));
        if (remaining.length === 0) {
          closeHints();
        } else {
          setHints({ ...currentHints, typed: nextTyped });
        }
        return;
      }

      if (event.defaultPrevented || event.isComposing) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTerminalFocused(document) || isBrowserSurfaceFocused()) return;

      // 2. Escape from an editable field (when no popup/dialog is open) enters Normal mode.
      if (isEditableFocused(event.target)) {
        if (event.key === "Escape" && !hasBlockingOverlay()) {
          const active = document.activeElement;
          if (active instanceof HTMLElement) {
            suppressComposerAutoFocus();
            active.blur();
            syncModeAttribute();
          }
        }
        return;
      }

      if (hasBlockingOverlay()) return;

      const consume = () => {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
      };

      const key = event.key;
      const now = Date.now();

      // Handle `gg` (jump to top).
      if (key === "g") {
        if (event.repeat) {
          consume();
          return;
        }
        if (now - gPressedAtRef.current <= GG_TIMEOUT_MS) {
          gPressedAtRef.current = 0;
          const scroller = findActiveScrollContainer();
          if (scroller) {
            consume();
            scrollerCtrl.animateTo(scroller, 0);
          }
        } else {
          consume();
          gPressedAtRef.current = now;
        }
        return;
      }
      gPressedAtRef.current = 0;

      if (key === "G") {
        const scroller = findActiveScrollContainer();
        if (scroller) {
          consume();
          scrollerCtrl.animateTo(scroller, scroller.scrollHeight);
        }
        return;
      }

      if (key === "j" || key === "k") {
        const scroller = findActiveScrollContainer();
        if (scroller) {
          consume();
          if (!event.repeat) {
            scrollerCtrl.startHold(key, scroller);
          }
        }
        return;
      }

      if (key === "d" || key === "u") {
        const scroller = findActiveScrollContainer();
        if (scroller) {
          consume();
          const delta = Math.max(160, Math.round(scroller.clientHeight * 0.48));
          scrollerCtrl.animateBy(scroller, key === "d" ? delta : -delta, ANIMATED_JUMP_MS);
        }
        return;
      }

      if (key === "i") {
        suppressAutoFocusUntil = 0;
        if (focusChatComposer()) {
          consume();
          syncModeAttribute();
        }
        return;
      }

      if (key === "J" || key === "K") {
        if (stepSidebarThread(key === "J" ? 1 : -1, suppressComposerAutoFocus)) {
          consume();
        }
        return;
      }

      if (key === "H" || key === "L") {
        if (stepRightPanelTab(key === "L" ? 1 : -1)) {
          consume();
        }
        return;
      }

      if (key === "f" || key === "F") {
        if (event.repeat) {
          consume();
          return;
        }
        const targets = collectHintTargets();
        if (targets.length > 0) {
          consume();
          setHints({
            mode: key === "F" ? "middle" : "click",
            targets,
            typed: "",
          });
        }
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "j" || event.key === "k") {
        scrollerCtrl.endHold(event.key);
      }
    };

    const onWheel = () => {
      scrollerCtrl.stop();
    };

    const onPointerDown = () => {
      suppressAutoFocusUntil = 0;
      if (readHints() !== null) closeHints();
    };

    const onBlur = () => {
      closeHints();
      scrollerCtrl.stop();
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("wheel", onWheel, { capture: true, passive: true });
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("focusin", onFocusIn, true);
    window.addEventListener("focusout", onFocusOut, true);
    window.addEventListener("blur", onBlur);
    return () => {
      scrollerCtrl.stop();
      delete document.documentElement.dataset.vimiumMode;
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("wheel", onWheel, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("focusin", onFocusIn, true);
      window.removeEventListener("focusout", onFocusOut, true);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  if (hints === null) return null;

  const visibleTargets = hints.targets.filter((target) => target.code.startsWith(hints.typed));

  return createPortal(
    <div
      aria-hidden
      data-vimium-hints=""
      className="pointer-events-none fixed inset-0 z-[9999] overflow-hidden"
    >
      {visibleTargets.map((target) => {
        const matched = target.code.slice(0, hints.typed.length);
        const rest = target.code.slice(hints.typed.length);
        return (
          <span
            key={target.code}
            style={{ top: target.top, left: target.left }}
            className="fixed inline-flex items-center rounded border border-black/35 bg-primary px-1 py-px font-mono text-3xs leading-tight font-bold tracking-wide text-primary-foreground uppercase shadow-md"
          >
            {matched ? <span className="opacity-45">{matched}</span> : null}
            <span>{rest}</span>
          </span>
        );
      })}
    </div>,
    document.body,
  );
}
