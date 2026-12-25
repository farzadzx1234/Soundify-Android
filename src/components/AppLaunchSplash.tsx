"use client";

import React, { useEffect, useState } from "react";
import { useI18n } from "@/context/I18nContext";

// Module-level guard guarantees the launch splash renders strictly once per cold app start
// and never re-appears during client-side Next.js route transitions.
let hasShownLaunchSplash = false;

export function AppLaunchSplash() {
  const { lang } = useI18n();
  const [visible, setVisible] = useState<boolean>(() => !hasShownLaunchSplash);
  const [ready, setReady] = useState(false);
  const [fading, setFading] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (!visible) return;
    hasShownLaunchSplash = true;

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const holdMs = prefersReducedMotion ? 240 : 760;
    const fadeMs = prefersReducedMotion ? 140 : 480;

    let fadeTimer = 0;
    let unmountTimer = 0;
    let raf1 = 0;
    let raf2 = 0;

    // Start fill & dismiss timers together once the underlying app commits two painted frames
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        setReducedMotion(prefersReducedMotion);
        setReady(true);

        fadeTimer = window.setTimeout(() => {
          setFading(true);
        }, holdMs);

        unmountTimer = window.setTimeout(() => {
          setVisible(false);
        }, holdMs + fadeMs);
      });
    });

    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
      window.clearTimeout(fadeTimer);
      window.clearTimeout(unmountTimer);
    };
  }, [visible]);

  if (!visible) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={lang === "fa" ? "در حال آماده‌سازی ساندیفای" : "Loading Soundify"}
      style={{ contain: "strict" }}
      className={`fixed inset-0 z-[99999] flex flex-col items-center justify-center bg-[var(--sf-bg)] text-[var(--sf-text)] select-none will-change-opacity [backface-visibility:hidden] transition-opacity duration-[480ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
        fading ? "opacity-0 pointer-events-none" : "opacity-100"
      }`}
    >
      {/* Subtle Apple-style atmospheric center glow (zero live GPU blur cost) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute h-72 w-72 rounded-full bg-[radial-gradient(circle,rgba(99,102,241,0.18)_0%,rgba(99,102,241,0.06)_45%,transparent_72%)]"
      />

      <div
        className={`relative z-10 flex flex-col items-center gap-5 px-6 text-center will-change-[opacity,transform] [backface-visibility:hidden] transition-[opacity,transform] duration-[460ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
          fading ? "opacity-0 scale-[1.02]" : "opacity-100 scale-100"
        }`}
      >
        <div className="relative h-20 w-20 rounded-[22px] overflow-hidden shadow-[0_18px_40px_rgba(99,102,241,0.28)] ring-1 ring-black/10 dark:ring-white/15 bg-black/5 dark:bg-white/5">
          <img
            src="/icons/icon-192.png"
            alt="Soundify"
            width={80}
            height={80}
            className="h-full w-full object-cover"
          />
        </div>

        <div className="space-y-1">
          <h1 className="text-2xl font-black tracking-tight text-[var(--sf-text)]">
            {lang === "fa" ? "ساندیفای" : "Soundify"}
          </h1>
          <p className="text-xs font-medium text-[var(--sf-muted)]">
            {lang === "fa" ? "در حال آماده‌سازی پخش..." : "Preparing your music..."}
          </p>
        </div>

        {/* Sleek determinate-feel launch loading bar */}
        <div
          aria-hidden="true"
          className="relative h-1 w-36 overflow-hidden rounded-full bg-black/[0.08] dark:bg-white/[0.12]"
        >
          <div
            className="h-full w-full rounded-full bg-gradient-to-r from-indigo-500 via-violet-500 to-indigo-400 origin-left will-change-transform"
            style={{
              transform: "scale3d(0.03, 1, 1)",
              animation: ready
                ? `soundifyLaunchFill ${reducedMotion ? 240 : 800}ms cubic-bezier(0.22, 1, 0.36, 1) forwards`
                : "none",
            }}
          />
          {!reducedMotion && (
            <div
              className="pointer-events-none absolute inset-y-0 left-0 w-1/2 bg-gradient-to-r from-transparent via-white/40 to-transparent will-change-transform"
              style={{
                transform: "translate3d(-120%, 0, 0)",
                animation: ready
                  ? "soundifyLaunchSheen 820ms cubic-bezier(0.25, 0.46, 0.45, 0.94) forwards"
                  : "none",
              }}
            />
          )}
        </div>
      </div>

      <style jsx>{`
        @keyframes soundifyLaunchFill {
          0% {
            transform: scale3d(0.03, 1, 1);
          }
          100% {
            transform: scale3d(1, 1, 1);
          }
        }
        @keyframes soundifyLaunchSheen {
          0% {
            transform: translate3d(-120%, 0, 0);
          }
          100% {
            transform: translate3d(260%, 0, 0);
          }
        }
      `}</style>
    </div>
  );
}
