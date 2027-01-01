"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { navigatePrimaryOrFallback, normalizePrimaryTab, useInstantPathname } from "@/components/PrimaryTabsHost";
import { useAuth } from "@/context/AuthContext";
import { usePlayer } from "@/context/PlayerContext";
import { syncAndroidSystemBarsStyle, useTheme } from "@/context/ThemeContext";
import { useDeviceSync } from "@/context/DeviceSyncContext";
import { dispatchAndroidBack, isAndroidNative, registerBackButtonHandler, setAppForegroundState } from "@/lib/androidBridge";
import { installLogSanitizer } from "@/lib/secureLogger";
import { secureStorage } from "@/lib/secureStorage";
import { runAfterInitialPaint } from "@/lib/startupScheduler";
import { checkDeviceIntegrity } from "@/lib/mobileSecurityIntegrity";

const MAX_SAFE_BOTTOM_INSET_PX = 120;
const MAX_SAFE_TOP_INSET_PX = 96;

/**
 * Normalizes Android safe-area inset CSS values (`--sab` / `--sat`) to valid,
 * bounded ASCII pixel strings so Persian/Arabic device locales (`۴۸px`) or malformed
 * values can never trigger CSS `IACVT` collapse on fixed bottom navigation bars.
 */
export function normalizeCssInsetPx(
  rawValue: string | null | undefined,
  fallbackPx: number,
  maxPx: number,
  treatZeroAsFallback = false
): string {
  const trimmed = (rawValue ?? "").trim();
  if (!trimmed) return `${fallbackPx}px`;

  const asciiDigits = trimmed
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660));

  const match = asciiDigits.match(/^(\d+(?:\.\d+)?)px$/i);
  if (!match) return `${fallbackPx}px`;

  const numeric = Math.round(Number(match[1]));
  if (!Number.isFinite(numeric) || numeric < 0) return `${fallbackPx}px`;
  if (treatZeroAsFallback && numeric === 0) return `${fallbackPx}px`;
  return `${Math.min(maxPx, numeric)}px`;
}

export function sanitizeDocumentSafeAreaInsets(): void {
  if (typeof document === "undefined" || !isAndroidNative()) return;
  const rootStyle = document.documentElement.style;
  const nextSab = normalizeCssInsetPx(
    rootStyle.getPropertyValue("--sab"),
    48,
    MAX_SAFE_BOTTOM_INSET_PX,
    true
  );
  const nextSat = normalizeCssInsetPx(
    rootStyle.getPropertyValue("--sat"),
    28,
    MAX_SAFE_TOP_INSET_PX,
    true
  );
  rootStyle.setProperty("--sab", nextSab);
  rootStyle.setProperty("--sat", nextSat);
}

export function AndroidInitializer() {
  useEffect(() => {
    if (!isAndroidNative()) return;
    const preventWebActions = (event: Event) => {
      const target = event.target;
      const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
      if (element?.closest("input, textarea, :read-write")) return;
      // Keep app long-press handlers running while suppressing the WebView menu.
      event.preventDefault();
    };
    const events = ["contextmenu", "selectstart", "dragstart"];
    events.forEach(name => document.addEventListener(name, preventWebActions));
    const preventPinchZoom = (event: TouchEvent) => {
      if (event.touches.length > 1) {
        event.preventDefault();
      }
    };
    const preventGestureZoom = (event: Event) => {
      event.preventDefault();
    };
    const preventCtrlWheelZoom = (event: WheelEvent) => {
      if (event.ctrlKey) {
        event.preventDefault();
      }
    };
    document.addEventListener("touchmove", preventPinchZoom, { passive: false });
    document.addEventListener("gesturestart", preventGestureZoom, { passive: false });
    document.addEventListener("wheel", preventCtrlWheelZoom, { passive: false });
    return () => {
      events.forEach(name => document.removeEventListener(name, preventWebActions));
      document.removeEventListener("touchmove", preventPinchZoom);
      document.removeEventListener("gesturestart", preventGestureZoom);
      document.removeEventListener("wheel", preventCtrlWheelZoom);
    };
  }, []);

  // Install log sanitizer and safe area insets immediately, but defer heavy crypto/vault init until after initial paint
  useEffect(() => {
    installLogSanitizer();
    sanitizeDocumentSafeAreaInsets();
    const cancel = runAfterInitialPaint(() => {
      sanitizeDocumentSafeAreaInsets();
      void secureStorage.init();
      void checkDeviceIntegrity();
    }, 800);
    return () => cancel();
  }, []);

  // Monitor foreground / background transitions to stop GPU/CPU hogs when multitasking or screen locked
  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleVisibility = () => {
      const visible = !document.hidden;
      if (visible) {
        sanitizeDocumentSafeAreaInsets();
        const isDarkSurface =
          document.documentElement.getAttribute("data-resolved-theme") === "dark" ||
          document.documentElement.getAttribute("data-player-expanded") === "true";
        syncAndroidSystemBarsStyle(isDarkSurface);
      }
      setAppForegroundState(visible);
    };
    const handleFocus = () => {
      sanitizeDocumentSafeAreaInsets();
      const isDarkSurface =
        document.documentElement.getAttribute("data-resolved-theme") === "dark" ||
        document.documentElement.getAttribute("data-player-expanded") === "true";
      syncAndroidSystemBarsStyle(isDarkSurface);
    };
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("focus", handleFocus);

    let stateHandleCleanup: (() => void) | undefined;
    const capAppAny = window.Capacitor?.Plugins?.App as {
      addListener?: (
        eventName: string,
        listenerFunc: (state: { isActive: boolean }) => void
      ) => Promise<{ remove: () => Promise<void> }> | { remove: () => void };
    } | null;

    if (capAppAny?.addListener) {
      const handle = capAppAny.addListener("appStateChange", ({ isActive }) => {
        if (isActive) {
          sanitizeDocumentSafeAreaInsets();
          const isDarkSurface =
            document.documentElement.getAttribute("data-resolved-theme") === "dark" ||
            document.documentElement.getAttribute("data-player-expanded") === "true";
          syncAndroidSystemBarsStyle(isDarkSurface);
        }
        setAppForegroundState(isActive);
      });
      stateHandleCleanup = () => {
        if (handle && "then" in handle) {
          handle.then((h) => h.remove()).catch(() => {});
        } else if (handle && "remove" in handle) {
          handle.remove();
        }
      };
    }

    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("focus", handleFocus);
      stateHandleCleanup?.();
    };
  }, []);

  const router = useRouter();
  const nextPathname = usePathname();
  const pathname = useInstantPathname(nextPathname);
  const { expanded, setExpanded } = usePlayer();
  const { resolved } = useTheme();
  const { authDialogOpen, closeAuthDialog } = useAuth();

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-player-expanded", expanded ? "true" : "false");
    }
    syncAndroidSystemBarsStyle(resolved === "dark" || expanded);
  }, [resolved, expanded]);
  const { devicePickerOpen, toggleDevicePicker } = useDeviceSync();

  // Register Back Button priority handlers:
  // 1. Full-screen Player Overlay
  // 2. Auth Dialog
  // 3. Soundify Connect Device Picker
  // 4. In-App Navigation (go back if not on home `/`)
  useEffect(() => {
    const unregister = registerBackButtonHandler(() => {
      if (expanded) {
        if (typeof window !== "undefined") {
          const ev = new CustomEvent("soundify-dismiss-now-playing", { cancelable: true });
          const notHandled = window.dispatchEvent(ev);
          if (notHandled) {
            setExpanded(false);
          }
        } else {
          setExpanded(false);
        }
        return true;
      }
      if (authDialogOpen) {
        closeAuthDialog();
        return true;
      }
      if (devicePickerOpen) {
        toggleDevicePicker();
        return true;
      }
      const livePath =
        typeof window !== "undefined" ? (window.location.pathname || "/") : pathname;
      if (livePath !== "/") {
        if (normalizePrimaryTab(livePath) !== null) {
          if (typeof window !== "undefined" && window.history.length > 1) {
            window.history.back();
          } else {
            navigatePrimaryOrFallback("/", (h) => router.push(h));
          }
          return true;
        }
        router.back();
        return true;
      }
      return false;
    });

    return unregister;
  }, [expanded, setExpanded, authDialogOpen, closeAuthDialog, devicePickerOpen, toggleDevicePicker, pathname, router]);

  // Hook into Capacitor native App backButton event if running natively
  useEffect(() => {
    if (typeof window === "undefined") return;

    let cleanup: (() => void) | undefined;

    // Use Capacitor's global plugin registry if present on window
    const capApp = (window.Capacitor?.Plugins?.App ?? null) as {
      addListener?: (
        eventName: string,
        listenerFunc: (info: { canGoBack: boolean }) => void
      ) => Promise<{ remove: () => Promise<void> }> | { remove: () => void };
      minimizeApp?: () => Promise<void> | void;
      exitApp?: () => void;
    } | null;

    if (capApp?.addListener) {
      const handle = capApp.addListener("backButton", ({ canGoBack }) => {
        const handled = dispatchAndroidBack();
        if (!handled) {
          const livePath = window.location.pathname || "/";
          if (canGoBack && livePath !== "/") {
            window.history.back();
          } else if (capApp.minimizeApp) {
            void capApp.minimizeApp();
          } else {
            capApp.exitApp?.();
          }
        }
      });

      cleanup = () => {
        if (handle && "then" in handle) {
          handle.then((h) => h.remove()).catch(() => {});
        } else if (handle && "remove" in handle) {
          handle.remove();
        }
      };
    } else {
      // Standard browser/webview popstate fallback
      const handlePopState = (e: PopStateEvent) => {
        if (expanded || authDialogOpen || devicePickerOpen) {
          e.preventDefault();
          dispatchAndroidBack();
        }
      };
      window.addEventListener("popstate", handlePopState);
      cleanup = () => window.removeEventListener("popstate", handlePopState);
    }

    return () => {
      cleanup?.();
    };
  }, [expanded, authDialogOpen, devicePickerOpen, pathname]);

  return null;
}
