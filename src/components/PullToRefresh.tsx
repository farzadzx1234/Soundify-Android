"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { CircleNotchIcon } from "@phosphor-icons/react";
import { useI18n } from "@/context/I18nContext";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";

export interface PullToRefreshProps {
  onRefresh: () => Promise<void> | void;
  children: React.ReactNode;
  disabled?: boolean;
  className?: string;
  pullThreshold?: number; // default: 64px
}

/**
 * Mobile-First Liquid Glass Pull-To-Refresh Component
 *
 * Provides smooth 120/144Hz spring-loaded pull-to-refresh with:
 * - Fast O(1) top-edge boundary detection (no getComputedStyle layout walk)
 * - RAF-coalesced compositor-only DOM transforms (zero per-pixel React re-renders)
 * - Tactile haptic feedback on threshold cross and release
 * - Subtle liquid glass spinner indicator centered for both RTL and LTR
 */
export function PullToRefresh({
  onRefresh,
  children,
  disabled = false,
  className = "",
  pullThreshold = 64,
}: PullToRefreshProps) {
  const { t } = useI18n();
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [thresholdReached, setThresholdReached] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const indicatorRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const spinnerRef = useRef<SVGSVGElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const startYRef = useRef(0);
  const startXRef = useRef(0);
  const pullDistanceRef = useRef(0);
  const isPullingRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  const isEligibleRef = useRef(false);
  const hasTriggeredThresholdHaptic = useRef(false);

  const applyPullStyles = useCallback(
    (damped: number, pulling: boolean, refreshingNow: boolean) => {
      const ind = indicatorRef.current;
      const pill = pillRef.current;
      const spin = spinnerRef.current;
      const content = contentRef.current;
      const progress = Math.min(1, Math.max(0, damped / pullThreshold));
      if (ind) {
        ind.style.transition = pulling
          ? "none"
          : "transform 260ms cubic-bezier(0.23, 1, 0.32, 1), opacity 220ms ease-out";
        ind.style.transform = `translate3d(0, ${damped - 44}px, 0)`;
        ind.style.opacity = String(
          refreshingNow ? 1 : Math.min(1, Math.max(0, (damped - 10) / 36)),
        );
      }
      if (pill) {
        pill.style.transition = pulling
          ? "none"
          : "transform 260ms cubic-bezier(0.23, 1, 0.32, 1)";
        const scale = refreshingNow ? 1 : 0.9 + 0.1 * progress;
        pill.style.transform = `scale3d(${scale.toFixed(3)}, ${scale.toFixed(3)}, 1)`;
      }
      if (spin && !refreshingNow) {
        const rotationDeg = Math.min(360, progress * 360);
        spin.style.transition = pulling ? "none" : "transform 0.25s ease-out";
        spin.style.transform = `rotate(${rotationDeg}deg)`;
      } else if (spin && refreshingNow) {
        spin.style.transform = "";
      }
      if (content) {
        content.style.transition = pulling
          ? "none"
          : "transform 340ms cubic-bezier(0.22, 1, 0.36, 1)";
        content.style.transform =
          damped > 0 ? `translate3d(0, ${damped}px, 0)` : "";
      }
    },
    [pullThreshold],
  );

  const schedulePullStyles = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      applyPullStyles(pullDistanceRef.current, isPullingRef.current, false);
    });
  }, [applyPullStyles]);

  const flushPullStylesNow = useCallback(
    (damped: number, pulling: boolean, refreshingNow: boolean) => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      pullDistanceRef.current = damped;
      isPullingRef.current = pulling;
      applyPullStyles(damped, pulling, refreshingNow);
    },
    [applyPullStyles],
  );

  const isRefreshingRef = useRef(isRefreshing);
  const disabledRef = useRef(disabled);
  const onRefreshRef = useRef(onRefresh);
  const activeMoveCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    isRefreshingRef.current = isRefreshing;
  }, [isRefreshing]);

  useEffect(() => {
    disabledRef.current = disabled;
  }, [disabled]);

  useEffect(() => {
    onRefreshRef.current = onRefresh;
  }, [onRefresh]);

  const detachActiveTouchListeners = useCallback(() => {
    if (activeMoveCleanupRef.current) {
      activeMoveCleanupRef.current();
      activeMoveCleanupRef.current = null;
    }
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const handleNativeTouchMove = (e: TouchEvent) => {
      if (!isEligibleRef.current || disabledRef.current || isRefreshingRef.current) {
        detachActiveTouchListeners();
        return;
      }
      if (e.touches.length !== 1) {
        isEligibleRef.current = false;
        detachActiveTouchListeners();
        setThresholdReached(false);
        flushPullStylesNow(0, false, false);
        return;
      }

      const currentY = e.touches[0].clientY;
      const currentX = e.touches[0].clientX;
      const deltaY = currentY - startYRef.current;
      const deltaX = currentX - startXRef.current;

      // If user is swiping horizontally or scrolling up, cancel eligibility and release touchmove immediately
      if ((Math.abs(deltaX) > Math.abs(deltaY) && Math.abs(deltaX) > 10) || deltaY < -4) {
        isEligibleRef.current = false;
        detachActiveTouchListeners();
        setThresholdReached(false);
        flushPullStylesNow(0, false, false);
        return;
      }

      if (deltaY > 0) {
        const damped = Math.min(96, Math.pow(deltaY, 0.85) * 1.5);
        pullDistanceRef.current = damped;
        isPullingRef.current = true;
        schedulePullStyles();

        if (damped >= pullThreshold && !hasTriggeredThresholdHaptic.current) {
          hasTriggeredThresholdHaptic.current = true;
          setThresholdReached(true);
          void triggerHapticFeedback("selection");
        } else if (damped < pullThreshold && hasTriggeredThresholdHaptic.current) {
          hasTriggeredThresholdHaptic.current = false;
          setThresholdReached(false);
        }

        if (e.cancelable && damped > 8) {
          try {
            e.preventDefault();
          } catch {
            // Ignored if passive
          }
        }
      } else if (pullDistanceRef.current > 0) {
        pullDistanceRef.current = 0;
        isPullingRef.current = false;
        schedulePullStyles();
      }
    };

    const handleNativeTouchEnd = () => {
      detachActiveTouchListeners();
      if (!isEligibleRef.current || disabledRef.current || isRefreshingRef.current) return;
      isEligibleRef.current = false;
      const finalPull = pullDistanceRef.current;
      hasTriggeredThresholdHaptic.current = false;
      setThresholdReached(false);

      if (finalPull >= pullThreshold) {
        setIsRefreshing(true);
        isRefreshingRef.current = true;
        flushPullStylesNow(48, false, true);
        void triggerHapticFeedback("refresh");

        void (async () => {
          try {
            await Promise.resolve(onRefreshRef.current());
          } catch {
            // Non-fatal
          } finally {
            setIsRefreshing(false);
            isRefreshingRef.current = false;
            flushPullStylesNow(0, false, false);
          }
        })();
      } else {
        flushPullStylesNow(0, false, false);
      }
    };

    const handleNativeTouchCancel = () => {
      detachActiveTouchListeners();
      isEligibleRef.current = false;
      hasTriggeredThresholdHaptic.current = false;
      setThresholdReached(false);
      if (!isRefreshingRef.current) {
        flushPullStylesNow(0, false, false);
      }
    };

    // Always passive so Chromium compositor never waits on main thread during normal scrolling or taps
    const handleNativeTouchStart = (e: TouchEvent) => {
      detachActiveTouchListeners();
      if (disabledRef.current || isRefreshingRef.current || e.touches.length !== 1) return;

      // Fast O(1) exit whenever scrolled down — zero non-passive listeners attached
      const scrollY = typeof window !== "undefined" ? window.scrollY : 0;
      const containerTop = container.scrollTop;
      if (scrollY > 2 || containerTop > 2) {
        isEligibleRef.current = false;
        return;
      }

      const target = e.target as HTMLElement | null;
      if (target?.closest('[role="slider"], input, select, textarea, [data-prevent-pull-refresh]')) {
        isEligibleRef.current = false;
        return;
      }

      // Check scrolled child containers without expensive getComputedStyle calls
      let el: HTMLElement | null = target;
      while (el && el !== container) {
        if (el.scrollTop > 2) {
          isEligibleRef.current = false;
          return;
        }
        el = el.parentElement;
      }

      startYRef.current = e.touches[0].clientY;
      startXRef.current = e.touches[0].clientX;
      isEligibleRef.current = true;
      hasTriggeredThresholdHaptic.current = false;

      container.addEventListener("touchmove", handleNativeTouchMove, { passive: false });
      container.addEventListener("touchend", handleNativeTouchEnd, { passive: true });
      container.addEventListener("touchcancel", handleNativeTouchCancel, { passive: true });
      activeMoveCleanupRef.current = () => {
        container.removeEventListener("touchmove", handleNativeTouchMove);
        container.removeEventListener("touchend", handleNativeTouchEnd);
        container.removeEventListener("touchcancel", handleNativeTouchCancel);
      };
    };

    container.addEventListener("touchstart", handleNativeTouchStart, { passive: true });

    return () => {
      detachActiveTouchListeners();
      container.removeEventListener("touchstart", handleNativeTouchStart);
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [detachActiveTouchListeners, flushPullStylesNow, pullThreshold, schedulePullStyles]);

  return (
    <div
      ref={containerRef}
      className={`relative sf-no-bounce ${className}`}
    >
      {/* Liquid Glass Pull Indicator */}
      <div
        ref={indicatorRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 flex justify-center z-30"
        style={{
          transform: "translate3d(0, -44px, 0)",
          opacity: 0,
        }}
      >
        <div
          ref={pillRef}
          style={{ transform: "scale3d(0.9, 0.9, 1)" }}
          className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[#0a0d14]/92 dark:bg-[#0c0e18]/94 border backdrop-blur-2xl text-white text-xs font-semibold transition-[border-color,box-shadow] duration-200 ${
            thresholdReached || isRefreshing
              ? "border-indigo-400/35 shadow-[0_12px_28px_rgba(0,0,0,0.48),0_0_20px_rgba(99,102,241,0.22),inset_0_1px_0_rgba(255,255,255,0.22)]"
              : "border-white/18 shadow-[0_12px_28px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.18)]"
          }`}
        >
          <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
            {isRefreshing && (
              <span
                aria-hidden="true"
                className="sf-update-icon-aura pointer-events-none absolute -inset-1 rounded-full bg-indigo-400/35"
              />
            )}
            <CircleNotchIcon
              ref={spinnerRef}
              size={16}
              className={`relative shrink-0 ${isRefreshing ? "animate-spin text-indigo-300" : "text-white/85"}`}
            />
          </span>
          <span className="tabular-nums">
            {isRefreshing
              ? t("refreshing")
              : thresholdReached
              ? t("releaseToRefresh")
              : t("pullToRefresh")}
          </span>
        </div>
      </div>

      {/* Content wrapper with rubber-band elastic displacement */}
      <div ref={contentRef}>
        {children}
      </div>
    </div>
  );
}
