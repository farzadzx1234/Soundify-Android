"use client";

import React, { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ArrowClockwiseIcon, PaletteIcon, SparkleIcon } from "@phosphor-icons/react";
import { useI18n } from "@/context/I18nContext";
import { Button, GlassSegmented } from "@/components/GlassControls";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { useSmoothSheetMotion } from "@/lib/useSmoothSheetMotion";
import {
  isLiquidGlassBootActive,
  restartAppForDesignChange,
  useLiquidGlassDesignPreference,
} from "./designMode";

const subscribeNoop = () => () => {};

export function LiquidGlassSettingsCard() {
  const { lang } = useI18n();
  const [designEnabled, setDesignEnabled] = useLiquidGlassDesignPreference();
  const bootActive = useSyncExternalStore(subscribeNoop, isLiquidGlassBootActive, () => true);
  const [restartPromptOpen, setRestartPromptOpen] = useState(false);
  const {
    sheetRef: restartSheetRef,
    backdropRef: restartBackdropRef,
    requestClose: requestCloseRestart,
    dragHandlers: restartDragHandlers,
  } = useSmoothSheetMotion({
    isOpen: restartPromptOpen,
    onDismissComplete: () => setRestartPromptOpen(false),
  });

  const needsRestart = designEnabled !== bootActive;

  useEffect(() => {
    if (!restartPromptOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setRestartPromptOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [restartPromptOpen]);

  const handleModeChange = (mode: string) => {
    const checked = mode !== "classic";
    if (checked === designEnabled) return;
    void triggerHapticFeedback("selection");
    setDesignEnabled(checked);
    if (checked !== bootActive) {
      setRestartPromptOpen(true);
    } else {
      setRestartPromptOpen(false);
    }
  };

  return (
    <section
      aria-label={lang === "fa" ? "پوسته و طراحی رابط کاربری" : "Interface Design Theme"}
      className="space-y-2"
    >
      <div className="flex items-center justify-between px-3">
        <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--sf-muted)]">
          {lang === "fa" ? "پوسته و طراحی رابط کاربری" : "Interface Design"}
        </h2>
        <span className="inline-flex items-center gap-1 rounded-full bg-indigo-500/15 border border-indigo-500/25 px-2 py-0.5 text-[10px] font-bold text-indigo-600 dark:text-indigo-300">
          <SparkleIcon size={10} weight="fill" aria-hidden="true" />
          {lang === "fa" ? "پیش‌فرض: شیشه مایع" : "Default: Liquid Glass"}
        </span>
      </div>

      <div className="rounded-[24px] bg-white/92 dark:bg-white/[0.045] border border-black/[0.07] dark:border-white/[0.08] shadow-[0_4px_20px_rgba(15,23,42,0.04)] dark:shadow-[0_6px_26px_rgba(0,0,0,0.3)] divide-y divide-black/[0.05] dark:divide-white/[0.06] overflow-hidden">
        <div className="flex flex-col gap-3 px-4 py-3.5">
          <div className="flex items-center gap-3 min-w-0">
            <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-gradient-to-br from-amber-500 to-rose-500 text-white shadow-sm shrink-0">
              <PaletteIcon size={17} weight="bold" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-semibold text-sm text-[var(--sf-text)]">
                  {lang === "fa" ? "حالت نمایش برنامه (شیشه مایع / کلاسیک)" : "UI Skin (Liquid Glass / Classic)"}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                    bootActive
                      ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                      : "bg-slate-500/15 text-slate-600 dark:text-slate-300"
                  }`}
                >
                  {bootActive
                    ? lang === "fa"
                      ? "شیشه مایع فعال"
                      : "Liquid Glass Active"
                    : lang === "fa"
                      ? "تم قبلی فعال"
                      : "Classic Active"}
                </span>
              </div>
              <p className="text-xs text-[var(--sf-muted)] truncate">
                {lang === "fa"
                  ? "نسخه شیشه مایع پیش‌فرض است؛ در صورت تمایل می‌توانید تم قبلی را بارگذاری کنید"
                  : "Liquid Glass is default; switch anytime to load the classic layout"}
              </p>
            </div>
          </div>

          <GlassSegmented
            aria-label={lang === "fa" ? "انتخاب پوسته رابط کاربری" : "Select Interface Design"}
            size="sm"
            fullWidth
            value={designEnabled ? "liquid" : "classic"}
            onValueChange={handleModeChange}
            items={[
              {
                value: "liquid",
                label: (
                  <span className="truncate font-semibold">
                    {lang === "fa" ? "تم جدید (شیشه مایع)" : "New (Liquid Glass)"}
                  </span>
                ),
              },
              {
                value: "classic",
                label: (
                  <span className="truncate font-semibold">
                    {lang === "fa" ? "تم قبلی (کلاسیک)" : "Classic (Previous)"}
                  </span>
                ),
              },
            ]}
          />
        </div>

        {needsRestart && (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-amber-500/[0.08] dark:bg-amber-400/[0.08]">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-bold text-amber-700 dark:text-amber-300">
                {designEnabled
                  ? lang === "fa"
                    ? "برای بازگشت به تم پیش‌فرض شیشه مایع، برنامه را مجدداً راه‌اندازی کنید."
                    : "Restart the app to load the default Liquid Glass theme."
                  : lang === "fa"
                    ? "برای بارگذاری تم قبلی (کلاسیک)، برنامه را مجدداً راه‌اندازی کنید."
                    : "Restart the app to load the previous Classic design."}
              </p>
            </div>
            <Button
              type="button"
              variant="filled"
              onClick={() => {
                void triggerHapticFeedback("selection");
                restartAppForDesignChange();
              }}
              icon={<ArrowClockwiseIcon size={15} weight="bold" aria-hidden="true" />}
              className="!min-h-[36px] !px-4 !text-xs font-bold shrink-0"
            >
              {lang === "fa" ? "راه‌اندازی مجدد" : "Restart App"}
            </Button>
          </div>
        )}
      </div>

      <p className="text-[11.5px] text-[var(--sf-muted)] px-3.5 leading-relaxed">
        {lang === "fa"
          ? "به‌صورت پیش‌فرض رابط مدرن شیشه مایع بارگذاری می‌شود. در صورت انتخاب «تم قبلی (کلاسیک)» و راه‌اندازی مجدد، ظاهر اولیه برنامه لود خواهد شد."
          : "Liquid Glass UI loads by default. Select Classic (Previous) and restart to switch back to the classic layout."}
      </p>

      {typeof document !== "undefined" &&
        restartPromptOpen &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="new-ui-restart-dialog-title"
            className="fixed inset-0 z-[130] flex items-end sm:items-center justify-center p-0 sm:p-4"
          >
            <div
              ref={restartBackdropRef}
              data-sheet-backdrop="true"
              onClick={() => requestCloseRestart()}
              aria-hidden="true"
              className="sf-lg-sheet-backdrop fixed inset-0 bg-black/65"
            />
            <div
              ref={restartSheetRef}
              {...restartDragHandlers}
              className="sf-lg-sheet-surface relative overflow-hidden z-10 w-full max-w-sm sm:max-w-md bg-white/98 dark:bg-[#121216]/98 text-[var(--sf-text)] rounded-t-[28px] sm:rounded-3xl p-6 pb-[max(2rem,calc(var(--sab,env(safe-area-inset-bottom,0px))+1.25rem))] shadow-[0_25px_60px_rgba(0,0,0,0.45)] border-t border-x sm:border border-black/[0.08] dark:border-white/10 space-y-4 touch-none select-none"
              onClick={(e) => e.stopPropagation()}
            >
              <div
                data-sheet-drag-handle="true"
                aria-hidden="true"
                className="h-8 w-28 -mt-3.5 mb-1 mx-auto flex items-center justify-center cursor-grab active:cursor-grabbing touch-none sm:hidden"
              >
                <span className="h-[4.5px] w-10 rounded-full bg-black/20 dark:bg-white/30" />
              </div>
              <div className="text-center space-y-2 pt-1">
                <div className="h-12 w-12 rounded-2xl bg-amber-500/15 text-amber-500 mx-auto flex items-center justify-center mb-1 ring-1 ring-amber-500/25">
                  <ArrowClockwiseIcon size={24} weight="bold" aria-hidden="true" />
                </div>
                <h3
                  id="new-ui-restart-dialog-title"
                  className="text-base font-extrabold text-[var(--sf-text)]"
                >
                  {designEnabled
                    ? lang === "fa"
                      ? "بارگذاری تم جدید (شیشه مایع)"
                      : "Load New Liquid Glass Theme"
                    : lang === "fa"
                      ? "بارگذاری تم قبلی (کلاسیک)"
                      : "Load Previous Classic Theme"}
                </h3>
                <p className="text-xs text-[var(--sf-muted)] leading-relaxed px-2">
                  {designEnabled
                    ? lang === "fa"
                      ? "با راه‌اندازی مجدد، پوسته پیش‌فرض شیشه مایع با پلیر تمام‌صفحه و کپسول‌های شیشه‌ای فعال می‌شود. الان راه‌اندازی مجدد شود؟"
                      : "Restarting will load the default Liquid Glass UI with full-bleed player and frosted glass capsules. Restart now?"
                    : lang === "fa"
                      ? "با راه‌اندازی مجدد، ظاهر برنامه به تم قبلی (کلاسیک) برمی‌گردد. الان برنامه راه‌اندازی مجدد شود؟"
                      : "Restarting will switch the interface to the previous Classic layout. Restart now?"}
                </p>
              </div>

              <div className="space-y-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    void triggerHapticFeedback("selection");
                    restartAppForDesignChange();
                  }}
                  className="sf-press w-full min-h-[50px] rounded-2xl bg-slate-950 dark:bg-white text-white dark:text-slate-950 font-bold text-sm cursor-pointer shadow-sm"
                >
                  {lang === "fa" ? "راه‌اندازی مجدد برنامه" : "Restart App Now"}
                </button>
                <button
                  type="button"
                  onClick={() => requestCloseRestart()}
                  className="sf-press w-full min-h-[48px] rounded-2xl bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/10 dark:hover:bg-white/15 text-[var(--sf-text)] font-semibold text-sm cursor-pointer border border-black/[0.08] dark:border-white/10"
                >
                  {lang === "fa" ? "بعداً" : "Later"}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </section>
  );
}
