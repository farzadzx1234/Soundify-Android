"use client";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  BooksIcon,
  CaretLeftIcon,
  CaretRightIcon,
  CloudSlashIcon,
  CompassIcon,
  GearSixIcon,
  HouseIcon,
  MagnifyingGlassIcon,
  MoonIcon,
  SignOutIcon,
  SlidersHorizontalIcon,
  SunIcon,
  UserCircleIcon,
  XIcon,
} from "@phosphor-icons/react";
import { AppLaunchSplash } from "@/components/AppLaunchSplash";
import { AudioEffectsSheet } from "@/components/AudioEffectsSheet";
import { Button, SearchField } from "@/components/GlassControls";
import { InstallPwaButton } from "@/components/InstallPwaButton";
import { PlaylistPickerSheet } from "@/components/PlaylistPickerSheet";
import { ReplayModal } from "@/components/ReplayModal";
import {
  PrimaryTabsHost,
  navigatePrimaryOrFallback,
  useInstantPathname,
} from "@/components/PrimaryTabsHost";
import { useAuth } from "@/context/AuthContext";
import { useDeviceSync } from "@/context/DeviceSyncContext";
import { useI18n } from "@/context/I18nContext";
import { usePlayer } from "@/context/PlayerContext";
import { useTheme } from "@/context/ThemeContext";
import { checkBackendHealth } from "@/lib/api";
import { isAppInForeground, subscribeToAppState } from "@/lib/androidBridge";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import {
  subscribeServerConnectivity,
  type ServerConnectivityStatus,
} from "@/lib/mobileBackend";
import {
  startNetworkResilience,
  subscribeNetworkResilience,
  triggerImmediateNetworkProbe,
} from "@/lib/networkResilience";
import { LiquidGlassBackdrop } from "./LiquidGlassBackdrop";
import { LiquidGlassMiniPlayer } from "./LiquidGlassMiniPlayer";
import { splitTrackArtists } from "@/lib/artistResolver";
import { OPEN_ARTIST_PROFILE_EVENT, type OpenArtistDetail } from "./artistNavigation";
import { notifySleepTimerTrackChanged, registerSleepTimerExpireHandler } from "./sleepTimer";
import { LG_MOTION, PillSquashModel, stepSpring, usePrefersReducedMotion } from "./motion";
import type { Track } from "@/lib/types";

const LiquidGlassNowPlaying = dynamic(
  () => import("./LiquidGlassNowPlaying").then((m) => m.LiquidGlassNowPlaying),
  { ssr: false },
);

const LiquidGlassArtistSheet = dynamic(
  () => import("./LiquidGlassArtistSheet").then((m) => m.LiquidGlassArtistSheet),
  { ssr: false },
);

const LiquidGlassArtistPickerSheet = dynamic(
  () => import("./LiquidGlassArtistPickerSheet").then((m) => m.LiquidGlassArtistPickerSheet),
  { ssr: false },
);

const DevicePickerPopover = dynamic(
  () => import("@/components/DevicePickerPopover").then((m) => m.DevicePickerPopover),
  { ssr: false },
);

const AuthDialog = dynamic(
  () => import("@/components/AuthDialog").then((m) => m.AuthDialog),
  { ssr: false },
);

const AppUpdateDialog = dynamic(
  () => import("@/components/AppUpdateDialog").then((m) => m.AppUpdateDialog),
  { ssr: false },
);

function LazyLiquidGlassNowPlaying() {
  const { expanded, currentTrack } = usePlayer();
  useEffect(() => {
    if (!currentTrack) return;
    const t = window.setTimeout(() => {
      void import("./LiquidGlassNowPlaying");
    }, 150);
    return () => window.clearTimeout(t);
  }, [currentTrack]);
  if (!expanded) return null;
  return <LiquidGlassNowPlaying />;
}

function LazyAuthDialog() {
  const { authDialogOpen } = useAuth();
  if (!authDialogOpen) return null;
  return <AuthDialog />;
}

function LazyDevicePickerPopover() {
  const { devicePickerOpen } = useDeviceSync();
  const [everOpened, setEverOpened] = useState(devicePickerOpen);

  if (devicePickerOpen && !everOpened) {
    setEverOpened(true);
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void import("@/components/DevicePickerPopover");
    }, 3200);
    return () => window.clearTimeout(timer);
  }, []);

  if (!devicePickerOpen && !everOpened) return null;
  return <DevicePickerPopover />;
}

interface NavTabItem {
  value: string;
  href: string;
  label: string;
  mobileLabel: string;
  icon: (active: boolean, size?: number) => React.ReactNode;
}

/**
 * Liquid Glass FloatingBottomBar + GlassSelectionPill physics:
 * - Travel spring: stiffness 280, damping 31.4
 * - Lift X/Y springs: stiffness 250, dampingX 19.0, dampingY 22.1
 * - Acceleration-coupled squash & stretch (STRETCH = 0.16, SQUASH = 0.5)
 * - Horizontal drag across tabs with haptic boundary ticks & spring settle
 */
const FloatingLiquidTabBar = React.memo(function FloatingLiquidTabBar({
  navItems,
  activeTabIndex,
  dir,
  onSelectIndex,
}: {
  navItems: NavTabItem[];
  activeTabIndex: number;
  dir: "rtl" | "ltr";
  onSelectIndex: (idx: number) => void;
}) {
  const reducedMotion = usePrefersReducedMotion();
  const trackRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startTab: number;
    moved: boolean;
    lastHapticTab: number;
    bounds: DOMRect | null;
  } | null>(null);
  const suppressClickRef = useRef(false);

  const n = navItems.length;
  const safeActive = activeTabIndex >= 0 ? activeTabIndex : 0;
  const prevActiveIndexRef = useRef(activeTabIndex);
  const squashModelRef = useRef<PillSquashModel | null>(null);

  const stateRef = useRef({
    pos: safeActive,
    vel: 0,
    target: safeActive,
    from: safeActive,
    travelSign: 0,
    travelSignEased: 0,
    squash: 0,
    liftX: 0,
    liftXVel: 0,
    liftY: 0,
    liftYVel: 0,
    lifted: false,
    dragging: false,
    dragTarget: safeActive,
    dragFollow: safeActive,
    rafId: null as number | null,
    lastTime: 0,
  });

  const paintPill = useCallback(() => {
    const pill = pillRef.current;
    if (!pill) return;
    const s = stateRef.current;
    const activePos = s.dragging ? s.dragFollow : s.pos;
    const visualStep = dir === "rtl" ? -activePos : activePos;

    // Acceleration-coupled squash & stretch (GlassSelectionPill.kt) + lifted lens expansion
    const span = Math.max(0.001, Math.abs(s.target - s.from));
    const lag = s.dragging
      ? Math.min(1, Math.abs(s.dragTarget - s.dragFollow) * 1.4 + 0.18)
      : Math.min(1, Math.abs(s.target - s.pos) / Math.max(1, span * 0.75));

    const dev = s.squash;
    const stretchX = (1 + lag * LG_MOTION.TAB_STRETCH + s.liftX * 0.11) * (1 + dev);
    const squashY = (1 - lag * LG_MOTION.TAB_STRETCH * LG_MOTION.TAB_SQUASH + s.liftY * 0.15) * (1 - dev);

    pill.style.transform = `translate3d(${(visualStep * 100).toFixed(3)}%, 0, 0) scale3d(${stretchX.toFixed(4)}, ${squashY.toFixed(4)}, 1)`;
    const lifted = s.lifted || s.liftX > 0.04 ? "true" : "false";
    if (pill.dataset.lifted !== lifted) pill.dataset.lifted = lifted;
  }, [dir]);

  const startLoop = useCallback(() => {
    const s = stateRef.current;
    if (s.rafId !== null) return;
    s.lastTime = performance.now();
    // The track stays fixed throughout a single spring animation.
    const stepPx = Math.max(40, (trackRef.current?.offsetWidth || 320) / n);

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - s.lastTime) / 1000));
      s.lastTime = now;

      let travelSettled = true;
      if (!s.dragging) {
        const [np, nv] = stepSpring(
          s.pos,
          s.vel,
          s.target,
          dt,
          LG_MOTION.TAB_TRAVEL_STIFFNESS,
          LG_MOTION.TAB_TRAVEL_DAMPING,
        );
        s.pos = np;
        s.vel = nv;
        travelSettled = Math.abs(np - s.target) < 0.003 && Math.abs(nv) < 0.04;
        if (travelSettled) {
          s.pos = s.target;
          s.vel = 0;
        }
      } else {
        s.dragFollow += (s.dragTarget - s.dragFollow) * (1 - Math.exp(-dt / 0.05));
        s.pos = s.dragFollow;
      }

      const span = Math.abs(s.target - s.from);
      const progress = span < 1e-4 ? 1 : Math.min(1, 1 - Math.abs(s.target - s.pos) / span);
      if (!s.dragging && (travelSettled || progress >= LG_MOTION.TAB_HANDOVER_START)) {
        s.lifted = false;
      }

      const liftTarget = s.lifted ? 1 : 0;
      const [lx, lxv] = stepSpring(
        s.liftX,
        s.liftXVel,
        liftTarget,
        dt,
        LG_MOTION.TAB_LIFT_STIFFNESS,
        LG_MOTION.TAB_LIFT_DAMPING_X,
      );
      const [ly, lyv] = stepSpring(
        s.liftY,
        s.liftYVel,
        liftTarget,
        dt,
        LG_MOTION.TAB_LIFT_STIFFNESS,
        LG_MOTION.TAB_LIFT_DAMPING_Y,
      );
      s.liftX = Math.abs(lx - liftTarget) < 0.001 && Math.abs(lxv) < 0.01 ? liftTarget : lx;
      s.liftXVel = s.liftX === liftTarget ? 0 : lxv;
      s.liftY = Math.abs(ly - liftTarget) < 0.001 && Math.abs(lyv) < 0.01 ? liftTarget : ly;
      s.liftYVel = s.liftY === liftTarget ? 0 : lyv;

      // Acceleration-coupled squash model (GlassSelectionPill.kt)
      const frac = s.dragging ? s.dragFollow : s.pos;
      if (!squashModelRef.current) {
        squashModelRef.current = new PillSquashModel();
      }
      const squashModel = squashModelRef.current;
      if (squashModel) {
        if (!squashModel.isTracking) squashModel.start();
        let nextSquash = squashModel.track(frac * stepPx, now / 1000, dt);
        if (s.travelSignEased === 0) {
          s.travelSignEased = s.travelSign;
        } else if (s.travelSignEased !== s.travelSign) {
          s.travelSignEased += (s.travelSign - s.travelSignEased) * (1 - Math.exp(-dt / 0.25));
          if (Math.abs(s.travelSign - s.travelSignEased) < 0.01) s.travelSignEased = s.travelSign;
        }
        const key = s.travelSignEased;
        if (key !== 0) {
          nextSquash = nextSquash * (1 - Math.abs(key)) - key * Math.abs(nextSquash);
        }
        s.squash = nextSquash;
      }

      paintPill();

      const liftSettled = !s.lifted && s.liftX === 0 && s.liftY === 0;
      if (!s.dragging && travelSettled && liftSettled && Math.abs(s.squash) < 0.001) {
        s.squash = 0;
        s.travelSign = 0;
        s.travelSignEased = 0;
        squashModel?.stop();
        s.rafId = null;
        return;
      }
      s.rafId = requestAnimationFrame(tick);
    };

    s.rafId = requestAnimationFrame(tick);
  }, [n, paintPill]);

  useLayoutEffect(() => {
    const s = stateRef.current;
    const prevIdx = prevActiveIndexRef.current;
    prevActiveIndexRef.current = activeTabIndex;
    if (s.dragging) return;
    if (reducedMotion || (prevIdx < 0 && activeTabIndex >= 0)) {
      if (s.rafId !== null) {
        cancelAnimationFrame(s.rafId);
        s.rafId = null;
      }
      s.pos = safeActive;
      s.target = safeActive;
      s.from = safeActive;
      s.vel = 0;
      s.travelSign = 0;
      s.travelSignEased = 0;
      s.squash = 0;
      s.lifted = false;
      s.liftX = 0;
      s.liftY = 0;
      squashModelRef.current?.stop();
      paintPill();
      return;
    }
    if (s.target !== safeActive) {
      s.from = s.pos;
      s.target = safeActive;
      s.travelSign = Math.sign(safeActive - s.pos);
      s.lifted = true;
      startLoop();
    } else {
      paintPill();
    }
  }, [activeTabIndex, safeActive, reducedMotion, paintPill, startLoop]);

  useEffect(() => {
    const state = stateRef.current;
    return () => {
      if (state.rafId !== null) {
        cancelAnimationFrame(state.rafId);
      }
    };
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary || e.button !== 0) return;
    suppressClickRef.current = false;
    const s = stateRef.current;
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startTab: safeActive,
      moved: false,
      lastHapticTab: safeActive,
      bounds: null,
    };
    if (!reducedMotion) {
      s.lifted = true;
      startLoop();
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    const track = trackRef.current;
    if (!drag || drag.pointerId !== e.pointerId || !track) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    // Require deliberate horizontal swipe (>= 22px & horizontally dominant) so mobile taps never hijack Settings/other tabs
    if (!drag.moved) {
      if (Math.abs(dx) < 22 || Math.abs(dx) <= Math.abs(dy) * 1.4) return;
      drag.moved = true;
      suppressClickRef.current = true;
      try {
        track.setPointerCapture(e.pointerId);
      } catch {}
      const s = stateRef.current;
      s.dragging = true;
      s.dragFollow = s.pos;
      s.dragTarget = s.pos;
      s.lifted = !reducedMotion;
      startLoop();
    }

    const rect = (drag.bounds ??= track.getBoundingClientRect());
    const width = Math.max(1, rect.width);
    const rel = dir === "rtl" ? (rect.right - e.clientX) / width : (e.clientX - rect.left) / width;
    const clamped = Math.max(0, Math.min(n - 1, rel * n - 0.5));
    stateRef.current.dragTarget = clamped;

    const approx = Math.round(clamped);
    if (approx !== drag.lastHapticTab) {
      drag.lastHapticTab = approx;
      void triggerHapticFeedback("selection");
    }
  };

  const finishPointer = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    const track = trackRef.current;
    if (track && track.hasPointerCapture(e.pointerId)) {
      try {
        track.releasePointerCapture(e.pointerId);
      } catch {}
    }

    const s = stateRef.current;
    if (drag.moved) {
      const targetIdx = cancelled
        ? safeActive
        : Math.max(0, Math.min(n - 1, Math.round(s.dragTarget)));
      s.dragging = false;
      s.from = s.dragFollow;
      s.pos = s.dragFollow;
      s.target = targetIdx;
      s.lifted = !reducedMotion;
      startLoop();
      if (!cancelled && targetIdx !== safeActive) {
        onSelectIndex(targetIdx);
      }
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 60);
    } else {
      s.lifted = false;
      startLoop();
    }
  };

  return (
    <nav
      aria-label="Mobile Navigation"
      className="lg:hidden fixed inset-x-4 sf-lg-floating-nav z-40 select-none touch-manipulation"
    >
      <div className="sf-lg-pill-glass mx-auto max-w-md rounded-full p-1">
        <div
          ref={trackRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => finishPointer(e, false)}
          onPointerCancel={(e) => finishPointer(e, true)}
          onClickCapture={(e) => {
            if (suppressClickRef.current) {
              e.preventDefault();
              e.stopPropagation();
            }
          }}
          className="relative touch-pan-y"
        >
          {activeTabIndex >= 0 && (
            <div aria-hidden="true" className="pointer-events-none absolute inset-0">
              <div
                ref={pillRef}
                data-lifted="false"
                className="sf-lg-tab-lens-pill h-full w-1/5 rounded-full will-change-transform"
              />
            </div>
          )}

          <div className="relative z-10 grid grid-cols-5 items-center">
            {navItems.map((item, idx) => {
              const active = idx === activeTabIndex;
              return (
                <Link
                  key={item.value}
                  href={item.href}
                  draggable={false}
                  onClick={(e) => {
                    void triggerHapticFeedback("selection");
                    if (active && typeof window !== "undefined") {
                      e.preventDefault();
                      window.dispatchEvent(
                        new CustomEvent("soundify-tab-reselect", { detail: { href: item.href } }),
                      );
                    } else if (!active) {
                      e.preventDefault();
                      const s = stateRef.current;
                      if (!reducedMotion && s.target !== idx) {
                        s.from = s.pos;
                        s.target = idx;
                        s.travelSign = Math.sign(idx - s.pos);
                        s.lifted = true;
                        startLoop();
                      }
                      React.startTransition(() => {
                        onSelectIndex(idx);
                      });
                    }
                  }}
                  aria-label={item.label}
                  aria-current={active ? "page" : undefined}
                  className={`flex flex-col items-center justify-center min-h-[52px] py-1.5 px-1 rounded-full cursor-pointer outline-none select-none transition-colors duration-200 ${
                    active
                      ? "text-slate-950 dark:text-white font-bold"
                      : "text-slate-600 dark:text-white/65 hover:text-slate-900 dark:hover:text-white/90"
                  }`}
                >
                  <span
                    className="transition-transform duration-300 ease-[cubic-bezier(0.34,1.48,0.64,1)]"
                    style={{
                      transform: active && !reducedMotion ? "scale3d(1.08, 1.08, 1)" : "scale3d(1, 1, 1)",
                    }}
                  >
                    {item.icon(active, 23)}
                  </span>
                  <span className="text-[10px] tracking-[0.02em] leading-tight mt-0.5 truncate max-w-full px-0.5">
                    {item.mobileLabel}
                  </span>
                </Link>
              );
            })}
          </div>
        </div>
      </div>
    </nav>
  );
});

const MemoLiquidGlassBackdrop = React.memo(LiquidGlassBackdrop);

function LiquidGlassSleepTimerSync() {
  const { isPlaying, currentTrack, volume, togglePlay, setVolume } = usePlayer();
  const stateRef = useRef({ isPlaying, volume, togglePlay, setVolume });

  useEffect(() => {
    stateRef.current = { isPlaying, volume, togglePlay, setVolume };
  }, [isPlaying, volume, togglePlay, setVolume]);

  useEffect(() => {
    notifySleepTimerTrackChanged(currentTrack?.id);
  }, [currentTrack?.id]);

  useEffect(() => {
    let fadeTimer: number | null = null;
    registerSleepTimerExpireHandler((shouldFadeOut) => {
      const { isPlaying: playingNow, volume: startVol, togglePlay: toggleNow, setVolume: setVolNow } = stateRef.current;
      if (!playingNow) return;
      if (!shouldFadeOut) {
        toggleNow();
        return;
      }
      const steps = 12;
      let step = 0;
      if (fadeTimer) window.clearInterval(fadeTimer);
      fadeTimer = window.setInterval(() => {
        step += 1;
        const nextVol = Math.max(0.02, startVol * (1 - step / steps));
        setVolNow(nextVol);
        if (step >= steps) {
          if (fadeTimer) window.clearInterval(fadeTimer);
          fadeTimer = null;
          stateRef.current.togglePlay();
          window.setTimeout(() => stateRef.current.setVolume(startVol), 250);
        }
      }, 220);
    });
    return () => {
      if (fadeTimer) window.clearInterval(fadeTimer);
      registerSleepTimerExpireHandler(null);
    };
  }, []);

  return null;
}

export function LiquidGlassShell({ children }: { children: React.ReactNode }) {
  const nextPathname = usePathname();
  const pathname = useInstantPathname(nextPathname);
  const router = useRouter();
  const { user, openAuthDialog, logout } = useAuth();
  const { lang, dir, toggleLang, t } = useI18n();
  const { isOffline, currentTrack } = usePlayer();
  const { resolved: resolvedTheme, setChoice: setThemeChoice } = useTheme();
  const isDarkTheme = resolvedTheme === "dark";
  const handleToggleTheme = useCallback(() => {
    void triggerHapticFeedback("selection");
    setThemeChoice(isDarkTheme ? "light" : "dark");
  }, [isDarkTheme, setThemeChoice]);
  const [quickQuery, setQuickQuery] = useState("");
  const [artistView, setArtistView] = useState<{ name: string; seedTrack: Track | null } | null>(null);
  const [artistPicker, setArtistPicker] = useState<{ artists: string[]; seedTrack: Track | null } | null>(null);
  const [backendOnline, setBackendOnline] = useState<boolean>(true);
  const [connectivityStatus, setConnectivityStatus] = useState<ServerConnectivityStatus>("online");
  const [isReconnecting, setIsReconnecting] = useState<boolean>(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const mobileHeaderRef = useRef<HTMLElement | null>(null);
  const mobileBrandRef = useRef<HTMLAnchorElement | null>(null);
  const headerScrolledRef = useRef(false);
  const backendOnlineRef = useRef<boolean>(true);
  const verifyConnectivityRef = useRef<(manual?: boolean) => Promise<boolean>>(async () => true);

  // Passive scroll hysteresis for mobile liquid water-drop brand capsule morph (zero React re-renders)
  useEffect(() => {
    if (typeof window === "undefined") return;
    let rafId: number | null = null;
    const applyScrolledAttr = (scrolled: boolean) => {
      const val = scrolled ? "true" : "false";
      if (mobileHeaderRef.current && mobileHeaderRef.current.dataset.scrolled !== val) {
        mobileHeaderRef.current.dataset.scrolled = val;
      }
      if (mobileBrandRef.current && mobileBrandRef.current.dataset.scrolled !== val) {
        mobileBrandRef.current.dataset.scrolled = val;
      }
    };
    const syncScroll = () => {
      rafId = null;
      const y = window.scrollY || document.documentElement.scrollTop || 0;
      const next = headerScrolledRef.current ? y > 10 : y > 22;
      if (next !== headerScrolledRef.current) {
        headerScrolledRef.current = next;
      }
      applyScrolledAttr(next);
    };
    const onScroll = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(syncScroll);
      }
    };
    syncScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [pathname]);

  // Wire global Artist Profile overlay for New UI (shows smooth picker when multiple artists collaborate)
  useEffect(() => {
    const onOpenArtist = (e: Event) => {
      const detail = (e as CustomEvent<OpenArtistDetail>).detail;
      if (!detail?.artistName) return;
      if (!detail.forceDirect) {
        const candidates =
          detail.artists && detail.artists.length >= 2
            ? detail.artists
            : splitTrackArtists(detail.artistName, detail.seedTrack?.title);
        if (candidates.length >= 2) {
          setArtistPicker({ artists: candidates, seedTrack: detail.seedTrack ?? null });
          return;
        }
      }
      setArtistPicker(null);
      setArtistView({ name: detail.artistName, seedTrack: detail.seedTrack ?? null });
    };
    window.addEventListener(OPEN_ARTIST_PROFILE_EVENT, onOpenArtist);
    return () => window.removeEventListener(OPEN_ARTIST_PROFILE_EVENT, onOpenArtist);
  }, []);

  // Keep data-ui-skin="liquid-glass" locked on <html> even across hydration recovery passes
  useLayoutEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.setAttribute("data-ui-skin", "liquid-glass");
    return () => {
      document.documentElement.removeAttribute("data-ui-skin");
    };
  }, []);

  useEffect(() => {
    let active = true;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let consecutiveOfflineChecks = 0;

    const isUiHidden = () =>
      !isAppInForeground() || (typeof document !== "undefined" && document.hidden);

    const scheduleNextCheck = (onlineNow: boolean) => {
      if (!active) return;
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      if (isUiHidden()) {
        return;
      }
      // Rapid 2.5s auto-reconnect while disconnected; relaxed 25s heartbeat while healthy
      const delayMs = onlineNow ? 25000 : 2500;
      const effectiveDelayMs = onlineNow
        ? delayMs
        : Math.min(15000, delayMs * Math.min(6, Math.max(1, consecutiveOfflineChecks)));
      pollTimer = setTimeout(() => {
        pollTimer = null;
        if (!active || isUiHidden()) return;
        if (!backendOnlineRef.current) {
          void triggerImmediateNetworkProbe();
        }
        void verifyConnectivity(false);
      }, effectiveDelayMs);
    };

    const verifyConnectivity = async (manual = false): Promise<boolean> => {
      if (!manual && isUiHidden()) {
        return backendOnlineRef.current;
      }
      if (manual && active) {
        consecutiveOfflineChecks = 0;
        setIsReconnecting(true);
      }
      // Always actively probe backend (never short-circuit on navigator.onLine === false,
      // which Android WebView frequently reports erroneously while VPNs are active).
      try {
        const res = await checkBackendHealth();
        if (active) {
          consecutiveOfflineChecks = res.ok ? 0 : consecutiveOfflineChecks + 1;
          const shouldFlipOffline = !res.ok && (manual || consecutiveOfflineChecks >= 2 || !backendOnlineRef.current);
          if (res.ok) {
            backendOnlineRef.current = true;
            setBackendOnline(true);
            setConnectivityStatus("online");
            setBannerDismissed(false);
          } else if (shouldFlipOffline) {
            backendOnlineRef.current = false;
            setBackendOnline(false);
            const navOnline = typeof navigator !== "undefined" ? navigator.onLine : true;
            setConnectivityStatus(navOnline ? "vpn_or_server_down" : "offline");
          }
          setIsReconnecting(false);
          scheduleNextCheck(res.ok || !shouldFlipOffline ? res.ok : false);
        }
        return res.ok;
      } catch {
        if (active) {
          consecutiveOfflineChecks += 1;
          const shouldFlipOffline = manual || consecutiveOfflineChecks >= 2 || !backendOnlineRef.current;
          if (shouldFlipOffline) {
            backendOnlineRef.current = false;
            setBackendOnline(false);
            const navOnline = typeof navigator !== "undefined" ? navigator.onLine : true;
            setConnectivityStatus(navOnline ? "vpn_or_server_down" : "offline");
          }
          setIsReconnecting(false);
          scheduleNextCheck(false);
        }
        return false;
      }
    };

    verifyConnectivityRef.current = verifyConnectivity;

    startNetworkResilience();
    void verifyConnectivity(false);

    const unsub = subscribeServerConnectivity((status) => {
      if (!active) return;
      const isNowOnline = status === "online";
      backendOnlineRef.current = isNowOnline;
      setConnectivityStatus(status);
      setBackendOnline(isNowOnline);
      if (isNowOnline) {
        setBannerDismissed(false);
        setIsReconnecting(false);
      }
      scheduleNextCheck(isNowOnline);
    });

    const unsubResilience = subscribeNetworkResilience((event) => {
      if (!active) return;
      if (event.isOnline) {
        backendOnlineRef.current = true;
        setBackendOnline(true);
        setConnectivityStatus("online");
        setBannerDismissed(false);
        setIsReconnecting(false);
        scheduleNextCheck(true);
      } else if (event.status === "offline") {
        backendOnlineRef.current = false;
        setBackendOnline(false);
        const browserOnline = typeof navigator !== "undefined" ? navigator.onLine : true;
        setConnectivityStatus(browserOnline ? "vpn_or_server_down" : "offline");
        scheduleNextCheck(false);
      }
    });

    const triggerFastReconnect = () => {
      if (isUiHidden()) return;
      consecutiveOfflineChecks = 0;
      void triggerImmediateNetworkProbe();
      void verifyConnectivity(false);
    };

    const handleOnline = () => triggerFastReconnect();
    const handleOffline = () => triggerFastReconnect();
    const handleFocus = () => {
      if (!backendOnlineRef.current) {
        triggerFastReconnect();
      }
    };
    const handleVisibility = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        triggerFastReconnect();
      } else if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
    };

    const unsubApp = subscribeToAppState((inFg) => {
      if (inFg) {
        triggerFastReconnect();
      } else if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
    });

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    window.addEventListener("focus", handleFocus);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibility);
    }

    return () => {
      active = false;
      if (pollTimer) clearTimeout(pollTimer);
      unsub();
      unsubResilience();
      unsubApp();
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("focus", handleFocus);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibility);
      }
    };
  }, []);

  const handleManualReconnect = useCallback(() => {
    void triggerHapticFeedback("selection");
    setIsReconnecting(true);
    void triggerImmediateNetworkProbe();
    void verifyConnectivityRef.current(true);
  }, []);

  const navItems = useMemo(
    () => [
      {
        value: "/",
        href: "/",
        label: t("navHome"),
        mobileLabel: t("navHomeShort"),
        icon: (active: boolean, size = 20) => (
          <HouseIcon size={size} weight={active ? "fill" : "regular"} aria-hidden="true" />
        ),
      },
      {
        value: "/explore",
        href: "/explore",
        label: t("navExplore"),
        mobileLabel: t("navExploreShort"),
        icon: (active: boolean, size = 20) => (
          <CompassIcon size={size} weight={active ? "fill" : "regular"} aria-hidden="true" />
        ),
      },
      {
        value: "/search",
        href: "/search",
        label: t("navSearch"),
        mobileLabel: t("navSearch"),
        icon: (active: boolean, size = 20) => (
          <MagnifyingGlassIcon size={size} weight={active ? "bold" : "regular"} aria-hidden="true" />
        ),
      },
      {
        value: "/library",
        href: "/library",
        label: t("navLibrary"),
        mobileLabel: t("navLibraryShort"),
        icon: (active: boolean, size = 20) => (
          <BooksIcon size={size} weight={active ? "fill" : "regular"} aria-hidden="true" />
        ),
      },
      {
        value: "/settings",
        href: "/settings",
        label: t("navSettings"),
        mobileLabel: t("navSettingsShort"),
        icon: (active: boolean, size = 20) => (
          <GearSixIcon size={size} weight={active ? "fill" : "regular"} aria-hidden="true" />
        ),
      },
    ],
    [t],
  );

  const activeTabIndex = useMemo(
    () =>
      navItems.findIndex((item) =>
        item.value === "/" ? pathname === "/" || pathname === "" : pathname.startsWith(item.value),
      ),
    [navItems, pathname],
  );

  const handleTabSelectIndex = useCallback(
    (idx: number) => {
      const item = navItems[idx];
      if (item && idx !== activeTabIndex) {
        void triggerHapticFeedback("selection");
        navigatePrimaryOrFallback(item.href, (h) => router.push(h));
      }
    },
    [activeTabIndex, navItems, router],
  );

  const isPlaylistDetail = pathname.startsWith("/playlist/");
  const isSettingsPath = pathname.startsWith("/settings");
  const [settingsSubPageOpen, setSettingsSubPageOpen] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncFromLocation = () => {
      if (!window.location.pathname.startsWith("/settings")) {
        setSettingsSubPageOpen(false);
        return;
      }
      try {
        setSettingsSubPageOpen(Boolean(new URLSearchParams(window.location.search).get("section")));
      } catch {
        setSettingsSubPageOpen(false);
      }
    };
    const onSubPageEvent = (e: Event) => {
      const open = Boolean((e as CustomEvent<{ open?: boolean }>).detail?.open);
      setSettingsSubPageOpen(open);
    };
    syncFromLocation();
    window.addEventListener("popstate", syncFromLocation);
    window.addEventListener("sf-settings-subpage-change", onSubPageEvent);
    return () => {
      window.removeEventListener("popstate", syncFromLocation);
      window.removeEventListener("sf-settings-subpage-change", onSubPageEvent);
    };
  }, [pathname]);

  const isSubPage =
    isPlaylistDetail ||
    pathname.startsWith("/track/") ||
    pathname.startsWith("/profile") ||
    pathname.startsWith("/history") ||
    pathname.startsWith("/studio") ||
    pathname.startsWith("/admin") ||
    (isSettingsPath && !settingsSubPageOpen);
  const hideMobileBrandOnSettingsSubPage = isSettingsPath && settingsSubPageOpen;

  const handleQuickSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = quickQuery.trim();
    router.push(q ? `/search?q=${encodeURIComponent(q)}` : "/search");
  };

  return (
    <div className="relative z-0 min-h-screen min-h-dvh flex flex-col lg:flex-row overflow-x-clip">
      <MemoLiquidGlassBackdrop />
      <LiquidGlassSleepTimerSync />

      <a href="#main-content" className="skip-link">
        {t("skipToContent")}
      </a>

      {/* Desktop Liquid Glass Obsidian Sidebar */}
      <aside className="hidden lg:flex lg:fixed lg:inset-y-4 lg:start-4 lg:w-60 z-30">
        <div className="sf-lg-pill-glass w-full rounded-[28px] p-4 flex flex-col justify-between">
          <div className="space-y-6">
            <Link href="/" className="flex items-center gap-3 px-2 py-1 group">
              <img
                src="/images/logo-icon.png"
                alt={t("brandName")}
                width={38}
                height={38}
                className="h-9 w-9 object-contain rounded-xl shadow-md transition-transform duration-300 group-hover:scale-105"
              />
              <div>
                <span className="block font-black text-lg leading-tight tracking-tight text-slate-900 dark:text-white">
                  {t("brandName")}
                </span>
                <span className="block text-[10.5px] text-slate-500 dark:text-zinc-400 font-semibold tracking-wide">
                  {lang === "fa" ? "شیشه مایع" : "Liquid Glass"}
                </span>
              </div>
            </Link>

            <nav aria-label="Primary">
              <ul className="space-y-1">
                {navItems.map((item) => {
                  const active =
                    item.value === "/" ? pathname === "/" || pathname === "" : pathname.startsWith(item.value);
                  return (
                    <li key={item.value}>
                      <Link
                        href={item.href}
                        onClick={(e) => {
                          e.preventDefault();
                          navigatePrimaryOrFallback(item.href, (h) => router.push(h));
                        }}
                        aria-current={active ? "page" : undefined}
                        className={`sf-lg-control-btn group flex items-center gap-3 rounded-full px-4 py-2.5 text-[13.5px] ${
                          active
                            ? "bg-slate-900 text-white dark:bg-white dark:text-zinc-950 font-bold shadow-sm"
                            : "font-medium text-slate-600 dark:text-zinc-400 hover:text-slate-950 dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                        }`}
                      >
                        <span className={active ? "" : "opacity-80 group-hover:opacity-100"}>
                          {item.icon(active, 19)}
                        </span>
                        <span>{item.label}</span>
                      </Link>
                    </li>
                  );
                })}
                {(user?.role === "admin" || user?.role === "creator") && (
                  <li className="pt-2 mt-2 border-t border-black/[0.07] dark:border-white/[0.08]">
                    <Link
                      href="/admin"
                      onClick={(e) => {
                        e.preventDefault();
                        navigatePrimaryOrFallback("/admin", (h) => router.push(h));
                      }}
                      aria-current={pathname.startsWith("/admin") ? "page" : undefined}
                      className={`sf-lg-control-btn group flex items-center gap-3 rounded-full px-4 py-2.5 text-[13.5px] ${
                        pathname.startsWith("/admin")
                          ? "bg-slate-900 text-white dark:bg-white dark:text-zinc-950 font-bold shadow-sm"
                          : "font-medium text-indigo-600 dark:text-indigo-300 hover:text-indigo-700 dark:hover:text-white hover:bg-indigo-500/10"
                      }`}
                    >
                      <SlidersHorizontalIcon
                        size={19}
                        weight={pathname.startsWith("/admin") ? "fill" : "bold"}
                        aria-hidden="true"
                      />
                      <span>
                        {user?.role === "admin"
                          ? t("navAdmin")
                          : lang === "fa"
                            ? "استودیو سازندگان"
                            : "Creator Studio"}
                      </span>
                    </Link>
                  </li>
                )}
              </ul>
            </nav>
          </div>

          <div className="space-y-2.5 pt-4 border-t border-black/[0.07] dark:border-white/[0.08]">
            <InstallPwaButton compact />
            {user ? (
              <div className="flex items-center justify-between gap-2 rounded-full bg-black/[0.04] dark:bg-white/[0.08] border border-black/[0.05] dark:border-white/[0.08] px-3 py-1.5">
                <Link
                  href="/profile"
                  aria-label={t("navProfile")}
                  className="flex items-center gap-2 min-w-0 flex-1 hover:opacity-85 transition-opacity"
                >
                  <span
                    className="h-7 w-7 rounded-full flex items-center justify-center text-xs font-bold text-white shrink-0"
                    style={{ backgroundColor: user.avatarColor }}
                  >
                    {user.displayName.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="truncate text-xs font-semibold text-slate-900 dark:text-white">
                    {user.displayName}
                  </span>
                </Link>
                <button
                  type="button"
                  onClick={() => void logout()}
                  aria-label={t("signOut")}
                  className="p-1.5 rounded-full text-slate-500 dark:text-zinc-400 hover:text-slate-950 dark:hover:text-white cursor-pointer"
                >
                  <SignOutIcon size={16} aria-hidden="true" />
                </button>
              </div>
            ) : (
              <Button
                type="button"
                variant="filled"
                onClick={openAuthDialog}
                icon={<UserCircleIcon size={18} aria-hidden="true" />}
                className="w-full justify-center !bg-slate-950 !text-white dark:!bg-white dark:!text-zinc-950"
              >
                {t("signIn")}
              </Button>
            )}
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 lg:ms-[268px] flex flex-col min-w-0">
        {/* Desktop Header */}
        <header className="hidden lg:block sticky top-0 z-20 px-6 pt-3 pb-2">
          <div className="mx-auto w-full max-w-[1600px]">
            <div className="sf-lg-pill-glass rounded-full px-4 py-2 flex items-center justify-between gap-3">
              <form onSubmit={handleQuickSearch} className="flex-1 max-w-sm transition-all duration-300 focus-within:max-w-md">
                <SearchField
                  aria-label={t("navSearch")}
                  placeholder={t("searchPlaceholder")}
                  value={quickQuery}
                  onValueChange={setQuickQuery}
                />
              </form>

              <div className="flex items-center gap-2 ms-auto shrink-0">
                <button
                  type="button"
                  onClick={handleManualReconnect}
                  aria-label="Server status"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/[0.04] dark:bg-white/[0.08] hover:bg-black/[0.08] dark:hover:bg-white/[0.14] text-xs font-semibold select-none transition-colors cursor-pointer"
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      isReconnecting
                        ? "bg-amber-400 animate-pulse"
                        : backendOnline
                          ? "bg-emerald-500"
                          : connectivityStatus === "vpn_or_server_down"
                            ? "bg-rose-500 animate-pulse"
                            : "bg-cyan-400 animate-pulse"
                    }`}
                  />
                  <span className="text-[11px] font-bold text-slate-800 dark:text-zinc-200">
                    {isReconnecting
                      ? lang === "fa"
                        ? "در حال اتصال..."
                        : "Connecting..."
                      : backendOnline
                        ? lang === "fa"
                          ? "سرور آنلاین"
                          : "Server"
                        : connectivityStatus === "vpn_or_server_down"
                          ? lang === "fa"
                            ? "قطع سرور"
                            : "Blocked"
                          : lang === "fa"
                            ? "آفلاین"
                            : "Offline"}
                  </span>
                </button>

                {isOffline && (
                  <Link
                    href="/library"
                    aria-label={t("offlineMode")}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 text-xs font-bold"
                  >
                    <CloudSlashIcon size={16} weight="bold" />
                    <span>{t("offlineMode")}</span>
                  </Link>
                )}

                <button
                  type="button"
                  onClick={handleToggleTheme}
                  aria-label={
                    lang === "fa"
                      ? isDarkTheme
                        ? "تغییر به حالت روشن"
                        : "تغییر به حالت تاریک"
                      : isDarkTheme
                        ? "Switch to light mode"
                        : "Switch to dark mode"
                  }
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-black/[0.04] dark:bg-white/[0.08] text-slate-800 dark:text-zinc-100 hover:bg-black/[0.08] dark:hover:bg-white/[0.14] transition-colors cursor-pointer"
                >
                  {isDarkTheme ? (
                    <MoonIcon size={16} weight="regular" aria-hidden="true" />
                  ) : (
                    <SunIcon size={16} weight="regular" aria-hidden="true" />
                  )}
                </button>

                <div
                  role="group"
                  aria-label="Language selector"
                  className="inline-flex items-center rounded-full bg-black/[0.04] dark:bg-white/[0.08] p-0.5"
                >
                  <button
                    type="button"
                    onClick={() => lang !== "fa" && toggleLang()}
                    aria-pressed={lang === "fa"}
                    className={`rounded-full px-3 py-1 min-h-[30px] text-xs font-bold transition-colors cursor-pointer ${
                      lang === "fa"
                        ? "bg-white text-slate-950 shadow-sm"
                        : "text-slate-500 dark:text-zinc-400"
                    }`}
                  >
                    فا
                  </button>
                  <button
                    type="button"
                    onClick={() => lang !== "en" && toggleLang()}
                    aria-pressed={lang === "en"}
                    className={`rounded-full px-3 py-1 min-h-[30px] text-xs font-bold transition-colors cursor-pointer ${
                      lang === "en"
                        ? "bg-white text-slate-950 shadow-sm"
                        : "text-slate-500 dark:text-zinc-400"
                    }`}
                  >
                    EN
                  </button>
                </div>
              </div>
            </div>
          </div>
        </header>

        {/* Mobile Liquid Glass Top Header (Editorial Brand + Split Theme/Language Glass Pill + Profile Avatar) */}
        <header
          ref={mobileHeaderRef}
          data-scrolled="false"
          data-playlist-detail={isPlaylistDetail ? "true" : "false"}
          className={`sf-lg-mobile-header lg:hidden sticky top-0 z-30 isolate pt-[max(0.65rem,var(--sat,env(safe-area-inset-top,0px)))] px-4 pb-3 flex items-center justify-between gap-3 pointer-events-none ${isPlaylistDetail ? "bg-transparent" : ""}`}
        >
          {!isPlaylistDetail && (
            <>
              <div
                aria-hidden="true"
                className="sf-lg-mobile-header-top-bg pointer-events-none absolute inset-0 -z-10 bg-gradient-to-b from-[#f4f4f6]/96 via-[#f4f4f6]/76 to-transparent dark:from-[#09090b]/96 dark:via-[#09090b]/76"
              />
              <div
                aria-hidden="true"
                className="sf-lg-mobile-header-frost pointer-events-none absolute inset-0 -z-10 bg-[#f4f4f6]/92 dark:bg-[#09090b]/92 backdrop-blur-xl border-b border-black/[0.04] dark:border-white/[0.05] shadow-[0_6px_22px_rgba(0,0,0,0.06)] dark:shadow-[0_10px_28px_rgba(0,0,0,0.45)]"
              />
            </>
          )}
          <div className="pointer-events-auto flex items-center gap-2 min-w-0">
            {hideMobileBrandOnSettingsSubPage ? null : isSubPage ? (
              <button
                type="button"
                onClick={() => {
                  void triggerHapticFeedback("selection");
                  if (typeof window !== "undefined" && window.history.length > 1) {
                    router.back();
                  } else {
                    router.push("/");
                  }
                }}
                aria-label={lang === "fa" ? "بازگشت" : "Back"}
                className="sf-lg-pill-glass sf-lg-control-btn inline-flex h-11 w-11 min-h-[44px] min-w-[44px] items-center justify-center rounded-full text-slate-900 dark:text-white cursor-pointer"
              >
                {lang === "fa" ? (
                  <CaretRightIcon size={20} weight="bold" aria-hidden="true" />
                ) : (
                  <CaretLeftIcon size={20} weight="bold" aria-hidden="true" />
                )}
              </button>
            ) : (
              <Link
                ref={mobileBrandRef}
                href="/"
                data-testid="mobile-brand-link"
                data-scrolled="false"
                className="sf-lg-brand-morph relative inline-flex items-center gap-1.5 h-9 ps-1.5 pe-3 rounded-full active:scale-[0.98]"
              >
                <span aria-hidden="true" className="sf-lg-brand-drop" />
                <span aria-hidden="true" className="sf-lg-brand-ripple" />
                <span aria-hidden="true" className="sf-lg-brand-capsule sf-lg-pill-glass rounded-full" />
                <img
                  src="/images/logo-glyph-white.png"
                  alt=""
                  aria-hidden="true"
                  width={33}
                  height={33}
                  className="relative z-10 h-[33px] w-[33px] -ms-0.5 scale-[1.16] object-contain invert dark:invert-0 shrink-0"
                />
                <span className="relative z-10 font-black text-[17.5px] leading-none tracking-tight text-slate-950 dark:text-white">
                  {t("brandName")}
                </span>
              </Link>
            )}
          </div>

          <div className="pointer-events-auto flex items-center gap-1.5 shrink-0">
            {/* Compact Clickable Online/Offline Server Status Pill (tap to force immediate reconnect) */}
            <button
              type="button"
              onClick={handleManualReconnect}
              data-testid="mobile-connectivity-pill"
              data-status={isReconnecting ? "reconnecting" : backendOnline ? "online" : connectivityStatus}
              aria-label={
                lang === "fa"
                  ? backendOnline
                    ? "وضعیت سرور: آنلاین — برای بررسی مجدد لمس کنید"
                    : "وضعیت سرور: آفلاین — برای اتصال مجدد لمس کنید"
                  : backendOnline
                    ? "Server status: Online — tap to refresh"
                    : "Server status: Offline — tap to reconnect"
              }
              className="sf-lg-pill-glass inline-flex h-10 px-2.5 items-center gap-1.5 rounded-full text-[11px] font-bold text-slate-900 dark:text-white/95 active:scale-95 transition-[transform,background-color,opacity] cursor-pointer select-none shrink-0"
            >
              <span
                aria-hidden="true"
                className={`h-2 w-2 rounded-full shrink-0 ${
                  isReconnecting
                    ? "bg-amber-400 animate-pulse shadow-[0_0_8px_rgba(251,191,36,0.75)]"
                    : backendOnline
                      ? "bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.7)]"
                      : connectivityStatus === "vpn_or_server_down"
                        ? "bg-rose-500 animate-pulse shadow-[0_0_8px_rgba(244,63,94,0.75)]"
                        : "bg-cyan-400 animate-pulse shadow-[0_0_8px_rgba(34,211,238,0.75)]"
                }`}
              />
              <span className="leading-none whitespace-nowrap">
                {isReconnecting
                  ? lang === "fa"
                    ? "اتصال..."
                    : "Sync..."
                  : backendOnline
                    ? lang === "fa"
                      ? "آنلاین"
                      : "Online"
                    : lang === "fa"
                      ? "آفلاین"
                      : "Offline"}
              </span>
            </button>

            {isOffline && (
              <Link
                href="/library"
                aria-label={t("offlineMode")}
                className="sf-lg-pill-glass inline-flex h-10 w-10 items-center justify-center rounded-full text-amber-500 shrink-0"
              >
                <CloudSlashIcon size={16} weight="bold" aria-hidden="true" />
              </Link>
            )}

            {/* Unified Split Liquid Glass Pill: [ Theme Toggle | Language Toggle ] */}
            <div
              role="group"
              aria-label={lang === "fa" ? "تنظیمات سریع ظاهر و زبان" : "Quick theme and language controls"}
              data-testid="mobile-split-control-pill"
              className="sf-lg-pill-glass inline-flex items-center rounded-full h-10 overflow-hidden"
            >
              <button
                type="button"
                onClick={handleToggleTheme}
                aria-label={
                  lang === "fa"
                    ? isDarkTheme
                      ? "تغییر به حالت روشن"
                      : "تغییر به حالت تاریک"
                    : isDarkTheme
                      ? "Switch to light mode"
                      : "Switch to dark mode"
                }
                aria-pressed={isDarkTheme}
                className="inline-flex h-10 min-w-[42px] px-2.5 items-center justify-center rounded-s-full text-slate-900 dark:text-white/95 hover:bg-black/[0.06] dark:hover:bg-white/[0.1] active:scale-95 transition-[transform,background-color,opacity] cursor-pointer"
              >
                {isDarkTheme ? (
                  <MoonIcon size={17} weight="regular" aria-hidden="true" />
                ) : (
                  <SunIcon size={17} weight="regular" aria-hidden="true" />
                )}
              </button>

              <span
                aria-hidden="true"
                data-testid="mobile-split-pill-divider"
                className="h-[16px] w-px shrink-0 bg-slate-900/18 dark:bg-white/22"
              />

              <button
                type="button"
                onClick={() => {
                  void triggerHapticFeedback("selection");
                  toggleLang();
                }}
                aria-label={lang === "fa" ? "تغییر زبان به انگلیسی" : "Switch language to Persian"}
                className="inline-flex h-10 min-w-[42px] px-2.5 items-center justify-center rounded-e-full text-[12.5px] font-extrabold tracking-tight text-slate-900 dark:text-white/95 hover:bg-black/[0.06] dark:hover:bg-white/[0.1] active:scale-95 transition-[transform,background-color,opacity] cursor-pointer select-none"
              >
                {lang === "fa" ? "فا" : "EN"}
              </button>
            </div>

            {user ? (
              <Link
                href="/profile"
                aria-label={t("navProfile")}
                className="inline-flex h-9 w-9 items-center justify-center rounded-full text-xs font-extrabold text-white shrink-0 ring-1 ring-black/10 dark:ring-white/20 shadow-[0_5px_14px_rgba(0,0,0,0.28)] active:scale-95 transition-transform"
                style={{ backgroundColor: user.avatarColor }}
              >
                {user.displayName.slice(0, 1).toUpperCase()}
              </Link>
            ) : (
              <button
                type="button"
                onClick={openAuthDialog}
                aria-label={t("signIn")}
                className="sf-lg-pill-glass inline-flex h-9 w-9 items-center justify-center rounded-full text-slate-900 dark:text-white active:scale-95 transition-transform cursor-pointer shrink-0"
              >
                <UserCircleIcon size={20} weight="regular" aria-hidden="true" />
              </button>
            )}
          </div>
        </header>

        {/* Global Server / VPN Connectivity Alert Banner (in-flow so it never obscures page headings) */}
        {connectivityStatus === "vpn_or_server_down" && !bannerDismissed && (
          <aside
            role="alert"
            aria-live="assertive"
            className="px-3 sm:px-6 pt-1 pb-2 z-20"
          >
            <div className="mx-auto w-full max-w-[1600px]">
              <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-[22px] bg-[#160d10]/95 border border-rose-500/35 shadow-lg backdrop-blur-2xl text-white">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <span className="h-2.5 w-2.5 rounded-full bg-rose-500 shrink-0" />
                <p className="text-xs sm:text-[13px] font-medium text-rose-100 leading-snug">
                  {lang === "fa"
                    ? "عدم برقراری ارتباط با سرور - اتصال اینترنت یا وضعیت فیلترشکن خود را بررسی کنید"
                    : "Cannot connect to server - check internet connection or VPN status"}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={async () => {
                    void triggerHapticFeedback("selection");
                    try {
                      const res = await checkBackendHealth();
                      setBackendOnline(res.ok);
                      setConnectivityStatus(res.ok ? "online" : "vpn_or_server_down");
                      if (res.ok) setBannerDismissed(false);
                    } catch {
                      setBackendOnline(false);
                      setConnectivityStatus("vpn_or_server_down");
                    }
                  }}
                  className="min-h-[32px] px-3.5 py-1 text-xs font-semibold rounded-full bg-rose-500/20 text-rose-200 border border-rose-500/35 cursor-pointer"
                >
                  {lang === "fa" ? "تلاش مجدد" : "Retry"}
                </button>
                <button
                  type="button"
                  onClick={() => setBannerDismissed(true)}
                  aria-label={t("close")}
                  className="h-7 w-7 inline-flex items-center justify-center rounded-full text-rose-300/70 hover:text-white cursor-pointer"
                >
                  <XIcon size={14} aria-hidden="true" />
                </button>
              </div>
            </div>
            </div>
          </aside>
        )}

        <main
          id="main-content"
          tabIndex={-1}
          className={`flex-1 px-4 sm:px-6 pt-2 lg:pb-32 ${
            currentTrack
              ? "pb-[max(10.5rem,calc(9rem+var(--sab,env(safe-area-inset-bottom,0px))))]"
              : "pb-[max(6.75rem,calc(5.5rem+var(--sab,env(safe-area-inset-bottom,0px))))]"
          }`}
        >
          <div className="mx-auto w-full max-w-[1600px]">
            <PrimaryTabsHost effectivePathname={pathname} enterClassName="sf-lg-page-enter">
              {children}
            </PrimaryTabsHost>
          </div>
        </main>
      </div>

      {/* Liquid Glass BottomFadeScrim behind floating bottom bars */}
      <div
        aria-hidden="true"
        className={`lg:hidden pointer-events-none fixed inset-x-0 bottom-0 z-[35] sf-lg-bottom-fade-scrim transition-[height] duration-200 ease-out ${
          currentTrack
            ? "h-[calc(8.5rem+max(15px,calc(var(--sab,env(safe-area-inset-bottom,0px))+6px)))]"
            : "h-[calc(5.2rem+max(15px,calc(var(--sab,env(safe-area-inset-bottom,0px))+6px)))]"
        }`}
      />

      {/* Mobile Floating Pill Bottom Nav (FloatingBottomBar.kt + GlassSelectionPill.kt physics) */}
      <FloatingLiquidTabBar
        navItems={navItems}
        activeTabIndex={activeTabIndex}
        dir={dir}
        onSelectIndex={handleTabSelectIndex}
      />

      <LiquidGlassMiniPlayer />
      <LazyLiquidGlassNowPlaying />
      {artistView && (
        <LiquidGlassArtistSheet
          artistName={artistView.name}
          seedTrack={artistView.seedTrack ?? null}
          onClose={() => setArtistView(null)}
        />
      )}
      {artistPicker && (
        <LiquidGlassArtistPickerSheet
          artists={artistPicker.artists}
          seedTrack={artistPicker.seedTrack ?? null}
          onSelectArtist={(name, seed) => {
            setArtistPicker(null);
            setArtistView({ name, seedTrack: seed });
          }}
          onClose={() => setArtistPicker(null)}
        />
      )}
      <LazyAuthDialog />
      <LazyDevicePickerPopover />
      <PlaylistPickerSheet />
      <AudioEffectsSheet />
      <ReplayModal />
      <AppUpdateDialog />
      <AppLaunchSplash />
    </div>
  );
}
