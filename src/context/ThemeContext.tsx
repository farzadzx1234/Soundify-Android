"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore } from "react";

export type ThemeChoice = "system" | "light" | "dark";

interface ThemeContextValue {
  choice: ThemeChoice;
  resolved: "light" | "dark";
  setChoice: (choice: ThemeChoice) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function syncAndroidSystemBarsStyle(darkSurface: boolean, bar?: "StatusBar" | "NavigationBar"): void {
  if (typeof window === "undefined") return;
  try {
    const capWindow = window as Window & {
      Capacitor?: {
        Plugins?: {
          SystemBars?: {
            setStyle?: (opts: { style: "DARK" | "LIGHT"; bar?: "StatusBar" | "NavigationBar" }) => Promise<void> | void;
          };
        };
      };
    };
    const systemBars = capWindow.Capacitor?.Plugins?.SystemBars;
    if (systemBars?.setStyle) {
      const style: "DARK" | "LIGHT" = darkSurface ? "DARK" : "LIGHT";
      const payload = bar ? { style, bar } : { style };
      void Promise.resolve(systemBars.setStyle(payload)).catch(() => {});
    }
  } catch {
    // Best-effort native bar contrast sync
  }
}

function applyThemeToDom(choice: ThemeChoice, systemDark: boolean) {
  const meta = document.querySelector('meta[name="color-scheme"]');
  const metaVal = choice === "system" ? "light dark" : choice;
  if (meta) {
    meta.setAttribute("content", metaVal);
  }
  if (choice === "system") {
    document.documentElement.removeAttribute("data-theme");
  } else {
    document.documentElement.setAttribute("data-theme", choice);
  }
  const resolved = choice === "system" ? (systemDark ? "dark" : "light") : choice;
  document.documentElement.setAttribute("data-resolved-theme", resolved);
  document.documentElement.classList.toggle("dark", resolved === "dark");
  const playerExpanded = document.documentElement.getAttribute("data-player-expanded") === "true";
  syncAndroidSystemBarsStyle(resolved === "dark" || playerExpanded);
}

const THEME_EVENT = "soundify-theme-change";
let pendingThemeChange = 0;

function subscribeSystemDark(cb: () => void): () => void {
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}

function getSystemDarkSnapshot(): boolean {
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function getSystemDarkServerSnapshot(): boolean {
  return true;
}

function subscribeChoice(cb: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === "color-scheme") cb();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(THEME_EVENT, cb);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(THEME_EVENT, cb);
  };
}

function getChoiceSnapshot(): ThemeChoice {
  try {
    const stored = localStorage.getItem("color-scheme");
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // ignore
  }
  return "system";
}

function getChoiceServerSnapshot(): ThemeChoice {
  return "system";
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const choice = useSyncExternalStore(subscribeChoice, getChoiceSnapshot, getChoiceServerSnapshot);
  const systemDark = useSyncExternalStore(subscribeSystemDark, getSystemDarkSnapshot, getSystemDarkServerSnapshot);

  useEffect(() => {
    applyThemeToDom(choice, systemDark);
  }, [choice, systemDark]);

  const setChoice = useCallback(
    (next: ThemeChoice) => {
      if (next === getChoiceSnapshot()) return;
      const change = ++pendingThemeChange;
      try {
        if (next === "system") {
          localStorage.removeItem("color-scheme");
        } else {
          localStorage.setItem("color-scheme", next);
        }
      } catch {
        // ignore
      }
      const isSysDark = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)").matches : systemDark;
      const commit = () => {
        if (change !== pendingThemeChange) return;
        applyThemeToDom(next, isSysDark);
        window.dispatchEvent(new Event(THEME_EVENT));
      };

      if (typeof document === "undefined") {
        commit();
        return;
      }

      const prefersReduced =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const root = document.documentElement;
      const targetDark = next === "system" ? isSysDark : next === "dark";
      if (prefersReduced || document.hidden || root.classList.contains("dark") === targetDark) {
        commit();
        return;
      }

      if (/; wv\)/.test(window.navigator?.userAgent || "")) {
        root.dataset.themeSnapshot = String(change);
        commit();
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (root.dataset.themeSnapshot === String(change)) delete root.dataset.themeSnapshot;
        }));
        return;
      }
      if (typeof document.startViewTransition === "function") {
        try {
          const transition = document.startViewTransition(() => {
            if (change !== pendingThemeChange) return;
            root.dataset.themeSnapshot = String(change);
            commit();
          });
          const cleanup = () => {
            if (root.dataset.themeSnapshot === String(change)) delete root.dataset.themeSnapshot;
          };
          void transition.finished.then(cleanup, cleanup);
          return;
        } catch {
          // Fall through to CSS transition fallback
        }
      }

      root.classList.add("sf-theme-fading");
      commit();
      window.setTimeout(() => {
        root.classList.remove("sf-theme-fading");
      }, 340);
    },
    [systemDark],
  );

  const resolved: "light" | "dark" = choice === "system" ? (systemDark ? "dark" : "light") : choice;

  const value = useMemo<ThemeContextValue>(
    () => ({ choice, resolved, setChoice }),
    [choice, resolved, setChoice],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside ThemeProvider");
  return ctx;
}
