"use client";

import { useCallback, useSyncExternalStore } from "react";

export const LIQUID_GLASS_DESIGN_STORAGE_KEY = "soundify_ui_liquid_glass_v1";
export const LIQUID_GLASS_DESIGN_EVENT = "soundify-liquid-glass-design-change";

let cachedBootState: boolean | null = null;

export function getLiquidGlassDesignPreference(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(LIQUID_GLASS_DESIGN_STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setLiquidGlassDesignPreference(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    if (enabled) {
      window.localStorage.setItem(LIQUID_GLASS_DESIGN_STORAGE_KEY, "true");
    } else {
      window.localStorage.setItem(LIQUID_GLASS_DESIGN_STORAGE_KEY, "false");
    }
    window.dispatchEvent(new Event(LIQUID_GLASS_DESIGN_EVENT));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function subscribeDesignPreference(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (e: StorageEvent) => {
    if (e.key === LIQUID_GLASS_DESIGN_STORAGE_KEY) onStoreChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(LIQUID_GLASS_DESIGN_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(LIQUID_GLASS_DESIGN_EVENT, onStoreChange);
  };
}

export function useLiquidGlassDesignPreference(): [boolean, (next: boolean) => void] {
  const pref = useSyncExternalStore(
    subscribeDesignPreference,
    getLiquidGlassDesignPreference,
    () => true,
  );

  const setPref = useCallback((next: boolean) => {
    setLiquidGlassDesignPreference(next);
  }, []);

  return [pref, setPref];
}

/**
 * Returns whether the current app session booted into Liquid Glass UI mode.
 * Locked at startup so toggling in Settings cleanly prompts for an app restart
 * without jarring mid-session layout mutations.
 */
export function isLiquidGlassBootActive(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return true;
  }
  if (cachedBootState !== null) {
    return cachedBootState;
  }
  const pref = getLiquidGlassDesignPreference();
  if (pref) {
    document.documentElement.setAttribute("data-ui-skin", "liquid-glass");
  } else {
    document.documentElement.removeAttribute("data-ui-skin");
  }
  cachedBootState = pref;
  return pref;
}

export function restartAppForDesignChange(): void {
  if (typeof window === "undefined") return;
  cachedBootState = null;
  window.location.reload();
}
