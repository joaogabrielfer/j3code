import { createContext, useContext, useEffect, useState } from "react";
import {
  DEFAULT_CLIENT_SETTINGS,
  type PanelAnimationDurationMs,
} from "@t3tools/contracts/settings";

import { useMediaQuery } from "./hooks/useMediaQuery";
import { updateClientSettings, useClientSettings } from "./hooks/useSettings";

const J3_PANEL_ANIMATION_MIGRATION_KEY = "j3:panel-animations-default-v1";
let migratedPanelAnimationDefault = false;

const PanelAnimationSuppressionContext = createContext(false);

export const PanelAnimationSuppressionProvider = PanelAnimationSuppressionContext.Provider;

/**
 * Whether panel animations are held off while `navigationKey`'s route paints. Never while they
 * are off anyway: the flag is a context value, so each flip renders every reader again.
 */
export function usePanelNavigationSuppression(navigationKey: string, animated: boolean): boolean {
  const [paintedNavigationKey, setPaintedNavigationKey] = useState<string | null>(null);
  const suppressed = animated && paintedNavigationKey !== navigationKey;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Wait two browser frames so the new route paints before panel animations are re-enabled; cancel the frames on change or unmount.
  useEffect(() => {
    if (!suppressed) return;
    let releaseFrame = 0;
    const paintFrame = window.requestAnimationFrame(() => {
      releaseFrame = window.requestAnimationFrame(() => setPaintedNavigationKey(navigationKey));
    });
    return () => {
      window.cancelAnimationFrame(paintFrame);
      window.cancelAnimationFrame(releaseFrame);
    };
  }, [navigationKey, suppressed]);

  return suppressed;
}

export function usePanelAnimationSettings(): {
  active: boolean;
  durationMs: PanelAnimationDurationMs;
} {
  const storedDurationMs = useClientSettings((settings) => settings.panelAnimationDurationMs);
  const prefersReducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const suppressed = useContext(PanelAnimationSuppressionContext);

  // One-time migration for profiles carried over from T3 Code (which saved 0ms by default).
  // Users can still intentionally set 0ms afterward in Appearance settings.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- upgrades legacy T3 0ms panel animation default once in client settings
  useEffect(() => {
    if (migratedPanelAnimationDefault || storedDurationMs !== 0) return;
    migratedPanelAnimationDefault = true;
    try {
      if (window.localStorage.getItem(J3_PANEL_ANIMATION_MIGRATION_KEY) === "1") return;
      window.localStorage.setItem(J3_PANEL_ANIMATION_MIGRATION_KEY, "1");
    } catch {
      return;
    }
    void updateClientSettings({
      panelAnimationDurationMs: DEFAULT_CLIENT_SETTINGS.panelAnimationDurationMs,
    });
  }, [storedDurationMs]);

  const durationMs =
    storedDurationMs === 0 && !migratedPanelAnimationDefault
      ? DEFAULT_CLIENT_SETTINGS.panelAnimationDurationMs
      : storedDurationMs;
  return { active: durationMs > 0 && !prefersReducedMotion && !suppressed, durationMs };
}

export function usePanelPresence<T>(
  open: boolean,
  value: T | null,
  animated: boolean,
  scopeKey: string | null,
  durationMs: PanelAnimationDurationMs,
): { present: boolean; value: T | null } {
  const [present, setPresent] = useState(open);
  const [retained, setRetained] = useState<{ scopeKey: string | null; value: T | null } | null>(
    open ? { scopeKey, value } : null,
  );
  if (open && (retained?.scopeKey !== scopeKey || retained.value !== value)) {
    setRetained({ scopeKey, value });
  }

  if (open && !present) setPresent(true);
  if (!open && !animated && present) setPresent(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the closing panel mounted for its CSS exit transition, then unmount it; the timer is cleared on reopen or unmount.
  useEffect(() => {
    if (open || !animated) return;
    const timeout = window.setTimeout(() => setPresent(false), durationMs);
    return () => window.clearTimeout(timeout);
  }, [animated, durationMs, open]);

  const retainedValue = retained?.scopeKey === scopeKey ? retained.value : null;
  const visible = open || (animated && present && retained?.scopeKey === scopeKey);
  return { present: visible, value: open ? value : visible ? retainedValue : null };
}
