"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CaretLeftIcon, CaretRightIcon, UserIcon, UsersThreeIcon, XIcon } from "@phosphor-icons/react";
import { useI18n } from "@/context/I18nContext";
import { registerBackButtonHandler } from "@/lib/androidBridge";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import type { Track } from "@/lib/types";

interface LiquidGlassArtistPickerSheetProps {
  artists: string[] | null;
  seedTrack: Track | null;
  onSelectArtist: (artistName: string, seedTrack: Track | null) => void;
  onClose: () => void;
}

export function LiquidGlassArtistPickerSheet({
  artists,
  seedTrack,
  onSelectArtist,
  onClose,
}: LiquidGlassArtistPickerSheetProps) {
  const { lang, dir, t, formatNum } = useI18n();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const isClosingRef = useRef(false);
  const dragRef = useRef<{ pointerId: number; startY: number; startTime: number; active: boolean } | null>(null);

  const [sheetVisible, setSheetVisible] = useState(false);
  const [isClosing, setIsClosing] = useState(false);
  const artistsKey = artists && artists.length > 0 ? artists.join("\u0001") : "";
  const [prevArtistsKey, setPrevArtistsKey] = useState(artistsKey);

  if (artistsKey !== prevArtistsKey) {
    setPrevArtistsKey(artistsKey);
    setIsClosing(false);
    setSheetVisible(false);
  }

  const isOpen = Boolean(artists && artists.length > 0);

  const isMobileViewport = useCallback(
    () => typeof window !== "undefined" && window.innerWidth < 640,
    [],
  );

  const prefersReducedMotion = useCallback(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    [],
  );

  // Promote picker into the browser Top Layer via showModal() so it ALWAYS sits above Now Playing <dialog>
  useLayoutEffect(() => {
    const dlg = dialogRef.current;
    if (!isOpen || !dlg) return;
    if (!dlg.open) {
      try {
        dlg.showModal();
      } catch {
        dlg.setAttribute("open", "");
      }
      try {
        dlg.focus({ preventScroll: true });
      } catch {}
    }
    return () => {
      if (dlg.open) {
        try {
          dlg.close();
        } catch {}
      }
    };
  }, [isOpen]);

  useEffect(() => {
    if (!artistsKey) {
      isClosingRef.current = false;
      return;
    }
    isClosingRef.current = false;
    if (sheetRef.current) {
      sheetRef.current.style.transition = "";
      sheetRef.current.style.transform = "";
    }
    if (backdropRef.current) {
      backdropRef.current.style.transition = "";
      backdropRef.current.style.opacity = "";
    }
    let raf1 = 0;
    let raf2 = 0;
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        setSheetVisible(true);
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, [artistsKey]);

  const requestClose = useCallback(
    (afterClose?: () => void) => {
      if (isClosingRef.current) return;
      isClosingRef.current = true;
      setIsClosing(true);
      setSheetVisible(false);
      const reduced = prefersReducedMotion();
      const exitMs = reduced ? 140 : 210;
      const mobile = isMobileViewport();
      if (sheetRef.current) {
        sheetRef.current.style.transition = reduced
          ? `opacity ${exitMs}ms cubic-bezier(0.23, 1, 0.32, 1)`
          : `transform ${exitMs}ms cubic-bezier(0.32, 0.72, 0, 1), opacity ${exitMs}ms cubic-bezier(0.23, 1, 0.32, 1)`;
        sheetRef.current.style.transform = reduced
          ? "translate3d(0, 0, 0)"
          : mobile
            ? "translate3d(0, 100%, 0)"
            : "translate3d(0, 14px, 0) scale(0.96)";
        sheetRef.current.style.opacity = reduced ? "0" : mobile ? "0.94" : "0";
      }
      if (backdropRef.current) {
        backdropRef.current.style.transition = `opacity ${exitMs}ms cubic-bezier(0.23, 1, 0.32, 1)`;
        backdropRef.current.style.opacity = "0";
      }
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
      closeTimerRef.current = window.setTimeout(() => {
        closeTimerRef.current = null;
        isClosingRef.current = false;
        const dlg = dialogRef.current;
        if (dlg?.open) {
          try {
            dlg.close();
          } catch {}
        }
        onClose();
        afterClose?.();
      }, exitMs);
    },
    [isMobileViewport, onClose, prefersReducedMotion],
  );

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    return registerBackButtonHandler(() => {
      requestClose();
      return true;
    });
  }, [isOpen, requestClose]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isClosingRef.current || e.button !== 0 || !isMobileViewport() || dragRef.current) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, a, [role='button']")) return;
    dragRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      startTime: performance.now(),
      active: true,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    if (sheetRef.current) sheetRef.current.style.transition = "none";
    if (backdropRef.current) backdropRef.current.style.transition = "none";
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || !drag.active || e.pointerId !== drag.pointerId) return;
    const rawDy = e.clientY - drag.startY;
    const dy = rawDy < 0 ? -(Math.abs(rawDy) * 0.25) / (1 + Math.abs(rawDy) / 180) : rawDy;
    if (sheetRef.current) {
      sheetRef.current.style.transform = `translate3d(0, ${dy}px, 0)`;
    }
    if (backdropRef.current && rawDy >= 0) {
      const progress = Math.min(1, rawDy / 320);
      backdropRef.current.style.opacity = String(Math.max(0.18, 1 - progress * 0.72));
    }
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
    const elapsed = Math.max(1, performance.now() - drag.startTime);
    const rawDy = e.clientY - drag.startY;
    const velocity = rawDy > 0 ? rawDy / elapsed : 0;
    if (rawDy > 72 || (rawDy > 22 && velocity > 0.11)) {
      requestClose();
      return;
    }
    if (sheetRef.current) {
      sheetRef.current.style.transition = "transform 300ms cubic-bezier(0.32, 0.72, 0, 1)";
      sheetRef.current.style.transform = "translate3d(0, 0, 0)";
    }
    if (backdropRef.current) {
      backdropRef.current.style.transition = "opacity 220ms cubic-bezier(0.23, 1, 0.32, 1)";
      backdropRef.current.style.opacity = "1";
    }
  };

  if (!isOpen || !artists) return null;

  return (
    <dialog
      ref={dialogRef}
      tabIndex={-1}
      aria-modal="true"
      aria-label={lang === "fa" ? "انتخاب خواننده" : "Select Artist"}
      data-testid="artist-picker-sheet"
      data-state={isClosing ? "closing" : sheetVisible ? "open" : "opening"}
      onCancel={(e) => {
        e.preventDefault();
        requestClose();
      }}
      className="sf-artist-picker-dialog fixed inset-0 z-[170] m-0 h-dvh w-screen max-w-none max-h-none border-0 bg-transparent p-0 outline-none overflow-hidden"
    >
      <div
        ref={backdropRef}
        style={{
          opacity: sheetVisible ? 1 : 0,
          transition: isClosing
            ? "opacity 210ms cubic-bezier(0.23, 1, 0.32, 1)"
            : "opacity 240ms cubic-bezier(0.23, 1, 0.32, 1)",
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            requestClose();
          }
        }}
        className="flex h-full w-full items-end sm:items-center justify-center bg-black/58 backdrop-blur-md p-0 sm:p-4"
      >
        <div
          ref={sheetRef}
          onClick={(e) => e.stopPropagation()}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          style={{
            transition: isClosing
              ? undefined
              : "transform 320ms cubic-bezier(0.32, 0.72, 0, 1), opacity 240ms cubic-bezier(0.23, 1, 0.32, 1)",
          }}
          className={`relative w-full max-w-md overflow-hidden rounded-t-[30px] sm:rounded-[28px] bg-[#f8f9fc]/96 dark:bg-[#13151f]/92 text-[var(--sf-text)] shadow-[0_24px_70px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.18)] border-t border-x sm:border border-black/[0.08] dark:border-white/[0.14] backdrop-blur-2xl will-change-transform touch-pan-x select-none pb-[max(2.75rem,calc(var(--sab,env(safe-area-inset-bottom,0px))+1.5rem))] sm:pb-5 ${
            sheetVisible
              ? "translate-y-0 sm:scale-100 opacity-100"
              : "translate-y-full sm:translate-y-3 sm:scale-[0.96] opacity-94 sm:opacity-0"
          }`}
        >
          <div className="w-10 h-1 rounded-full bg-black/20 dark:bg-white/25 mx-auto mt-2.5 sm:hidden" />

          <div className="flex items-center justify-between gap-3 px-5 pt-4 pb-3 border-b border-black/[0.06] dark:border-white/[0.08]">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="h-9 w-9 shrink-0 rounded-2xl bg-indigo-500/12 dark:bg-white/[0.09] text-indigo-600 dark:text-white inline-flex items-center justify-center">
                <UsersThreeIcon size={18} weight="duotone" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h2 className="text-[15px] font-black tracking-tight text-[var(--sf-text)] truncate">
                  {lang === "fa" ? "انتخاب خواننده" : "Choose Artist"}
                </h2>
                <p className="text-[11px] font-medium text-[var(--sf-muted)] tabular-nums">
                  {lang === "fa"
                    ? `${formatNum(artists.length)} هنرمند در این آهنگ`
                    : `${artists.length} artists on this track`}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => requestClose()}
              aria-label={t("close")}
              className="h-10 w-10 min-h-[44px] min-w-[44px] shrink-0 rounded-full inline-flex items-center justify-center bg-black/[0.06] hover:bg-black/[0.1] dark:bg-white/[0.1] dark:hover:bg-white/[0.16] text-[var(--sf-text)] transition-[transform,background-color] duration-150 active:scale-[0.94] cursor-pointer"
            >
              <XIcon size={17} weight="bold" aria-hidden="true" />
            </button>
          </div>

          <div className="px-3 py-2.5 max-h-[55dvh] overflow-y-auto space-y-1.5">
            {artists.map((name, idx) => (
              <button
                key={`${name}-${idx}`}
                type="button"
                data-testid={`artist-picker-option-${idx}`}
                style={{
                  transitionDelay: sheetVisible ? `${Math.min(idx, 6) * 35}ms` : "0ms",
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  void triggerHapticFeedback("selection");
                  requestClose(() => onSelectArtist(name, seedTrack));
                }}
                className={`w-full min-h-[54px] flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-2xl bg-black/[0.03] hover:bg-black/[0.06] dark:bg-white/[0.055] dark:hover:bg-white/[0.11] border border-black/[0.04] dark:border-white/[0.07] text-start transition-[transform,opacity,background-color] duration-200 active:scale-[0.97] cursor-pointer ${
                  sheetVisible ? "opacity-100 translate-y-0" : "opacity-0 translate-y-2"
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <span className="h-10 w-10 shrink-0 rounded-full bg-gradient-to-br from-indigo-500/20 to-emerald-500/20 dark:from-white/[0.14] dark:to-white/[0.06] ring-1 ring-black/[0.08] dark:ring-white/[0.14] inline-flex items-center justify-center text-[var(--sf-text)]">
                    <UserIcon size={18} weight="fill" aria-hidden="true" />
                  </span>
                  <span className="text-[14px] font-bold text-[var(--sf-text)] truncate">
                    <bdi>{name}</bdi>
                  </span>
                </span>
                {dir === "rtl" ? (
                  <CaretLeftIcon size={16} weight="bold" className="text-[var(--sf-muted)] shrink-0" aria-hidden="true" />
                ) : (
                  <CaretRightIcon size={16} weight="bold" className="text-[var(--sf-muted)] shrink-0" aria-hidden="true" />
                )}
              </button>
            ))}
          </div>
        </div>
      </div>
    </dialog>
  );
}
