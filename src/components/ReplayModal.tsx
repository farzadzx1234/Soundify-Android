"use client";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ClockIcon,
  FlameIcon,
  MusicNotesIcon,
  SparkleIcon,
  TrophyIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useI18n } from "@/context/I18nContext";
import { registerBackButtonHandler } from "@/lib/androidBridge";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { useSmoothSheetMotion } from "@/lib/useSmoothSheetMotion";
import {
  getAvailableReplayMonths,
  getReplayLogStore,
  getReplaySummary,
  REPLAY_OPEN_EVENT,
  type ReplayPeriod,
} from "@/lib/listeningPersonalization";
import { Button, GlassSegmented } from "./GlassControls";
import { OptimizedTrackImage } from "./OptimizedTrackImage";

function formatListeningDuration(totalSec: number, lang: "fa" | "en"): string {
  const safeSec = Math.max(0, Math.round(totalSec));
  const mins = Math.floor(safeSec / 60);
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (lang === "fa") {
    const toFa = (n: number) => String(n).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)] || d);
    if (hours > 0) {
      return `${toFa(hours)} ساعت${remMins > 0 ? ` و ${toFa(remMins)} دقیقه` : ""}`;
    }
    if (mins > 0) {
      return `${toFa(mins)} دقیقه`;
    }
    if (safeSec > 0) {
      return `${toFa(safeSec)} ثانیه`;
    }
    return `${toFa(0)} دقیقه`;
  }
  if (hours > 0) return `${hours}h ${remMins}m`;
  if (mins > 0) return `${mins} min`;
  if (safeSec > 0) return `${safeSec}s`;
  return "0 min";
}

export function ReplayModal() {
  const { lang, dir, pickText, formatNum } = useI18n();
  const isFa = lang === "fa";

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [open, setOpen] = useState(false);
  const [log, setLog] = useState<ReturnType<typeof getReplayLogStore> | null>(null);
  const [period, setPeriod] = useState<ReplayPeriod>("month");
  const [selectedMonth, setSelectedMonth] = useState<string | undefined>(undefined);
  const [availableMonths, setAvailableMonths] = useState<string[]>([]);

  useEffect(() => {
    const onOpen = () => {
      const snapshot = getReplayLogStore();
      const months = getAvailableReplayMonths(snapshot);
      setAvailableMonths(months);
      setSelectedMonth((prev) => prev || months[0]);
      setLog(snapshot);
      setOpen(true);
    };
    window.addEventListener(REPLAY_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(REPLAY_OPEN_EVENT, onOpen);
  }, []);

  const handleCloseComplete = useCallback(() => {
    setOpen(false);
    setLog(null);
  }, []);

  const {
    sheetRef,
    backdropRef,
    requestClose,
    dragHandlers,
  } = useSmoothSheetMotion({
    isOpen: open,
    onDismissComplete: handleCloseComplete,
    dialogRef,
  });

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) {
        try {
          dialog.showModal();
        } catch {
          try {
            dialog.setAttribute("open", "true");
          } catch {}
        }
      }
    } else if (dialog.open) {
      try {
        dialog.close();
      } catch {}
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    return registerBackButtonHandler(() => {
      requestClose();
      return true;
    });
  }, [open, requestClose]);

  const summary = useMemo(() => {
    return log ? getReplaySummary(period, selectedMonth, lang, log) : null;
  }, [lang, period, selectedMonth, log]);

  const topArtist = summary?.topArtists[0];
  const topArtistTrack = useMemo(() => {
    if (!topArtist || !summary) return undefined;
    return summary.topTracks.find((tr) => tr.canonicalArtistKey === topArtist.key) ?? summary.topTracks[0];
  }, [summary, topArtist]);

  return (
    <dialog
      ref={dialogRef}
      dir={dir}
      data-custom-backdrop="true"
      className="sf-picker-dialog"
      aria-label="Soundify Replay"
      onCancel={(e) => {
        e.preventDefault();
        requestClose();
      }}
    >
      {open && summary && (
        <div
          ref={backdropRef}
          data-sheet-backdrop="true"
          onClick={() => requestClose()}
          aria-hidden="true"
          className="sf-lg-sheet-backdrop fixed inset-0 bg-black/64"
        />
      )}
      {open && summary && (
        <div
          ref={sheetRef}
          className="sf-picker-sheet sf-lg-sheet-surface relative z-10 w-full max-w-[480px] max-h-[82dvh] flex flex-col overflow-hidden rounded-t-[32px] sm:rounded-[28px] bg-white/95 dark:bg-[#11131a]/96 backdrop-blur-3xl border border-black/[0.08] dark:border-white/[0.14] shadow-[0_24px_72px_rgba(0,0,0,0.52)] text-[var(--sf-text)]"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Fixed Header (touch-none 1:1 vertical drag handle) */}
          <div {...dragHandlers} className="shrink-0 px-5 pt-3 pb-2 touch-none select-none">
            <div className="mx-auto mb-2.5 h-1 w-10 rounded-full bg-black/18 dark:bg-white/25 sm:hidden" />
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="h-9 w-9 rounded-2xl bg-black/[0.06] dark:bg-white/[0.1] border border-black/[0.06] dark:border-white/[0.12] text-[var(--sf-text)] flex items-center justify-center shrink-0">
                  <TrophyIcon size={18} weight="bold" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <h2 className="text-[16.5px] font-black tracking-tight truncate">
                    Soundify Replay
                  </h2>
                  <p className="text-[11px] text-[var(--sf-muted)] truncate">
                    {isFa ? "خلاصه شنیداری شما" : "Your listening highlights"}
                  </p>
                </div>
              </div>
              <Button
                variant="ghost"
                icon={<XIcon size={18} weight="bold" />}
                onClick={() => requestClose()}
                aria-label={isFa ? "بستن" : "Close"}
              />
            </div>
          </div>

          {/* Scrollable Body */}
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 pb-[max(2rem,calc(var(--sab,env(safe-area-inset-bottom,0px))+1.1rem))] space-y-3.5">
            {/* Period Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <GlassSegmented
                aria-label={isFa ? "بازه زمانی" : "Replay period"}
                size="sm"
                value={period}
                onValueChange={(v) => {
                  void triggerHapticFeedback("selection");
                  setPeriod(v as ReplayPeriod);
                }}
                items={[
                  { value: "month", label: isFa ? "این ماه" : "Month" },
                  { value: "year", label: isFa ? "امسال" : "Year" },
                  { value: "all", label: isFa ? "کل تاریخ" : "All Time" },
                ]}
              />
              {period === "month" && availableMonths.length > 1 && (
                <select
                  value={selectedMonth || availableMonths[0]}
                  onChange={(e) => setSelectedMonth(e.target.value)}
                  aria-label={isFa ? "انتخاب ماه" : "Select month"}
                  className="h-9 rounded-full px-3 text-xs font-mono bg-black/[0.05] dark:bg-white/[0.08] border border-black/[0.08] dark:border-white/[0.12] text-[var(--sf-text)]"
                >
                  {availableMonths.map((mk) => (
                    <option key={mk} value={mk}>
                      {mk}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {/* Monochrome Apple Glass Stat Bento Row */}
            <div className="grid grid-cols-3 gap-2.5">
              <div className="rounded-2xl p-3 bg-black/[0.04] dark:bg-white/[0.055] border border-black/[0.07] dark:border-white/[0.1] shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]">
                <ClockIcon size={16} className="text-[var(--sf-text)] opacity-65 mb-1.5" aria-hidden="true" />
                <div className="text-[14px] font-black leading-tight tabular-nums truncate">
                  {formatListeningDuration(summary.totalSeconds, lang)}
                </div>
                <div className="text-[10.5px] text-[var(--sf-muted)] mt-0.5">
                  {isFa ? "مدت شنیدن" : "Time Listened"}
                </div>
              </div>

              <div className="rounded-2xl p-3 bg-black/[0.04] dark:bg-white/[0.055] border border-black/[0.07] dark:border-white/[0.1] shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]">
                <FlameIcon size={16} className="text-[var(--sf-text)] opacity-65 mb-1.5" aria-hidden="true" />
                <div className="text-[15.5px] font-black leading-tight tabular-nums">
                  {formatNum(summary.totalPlays)}
                </div>
                <div className="text-[10.5px] text-[var(--sf-muted)] mt-0.5">
                  {isFa ? "تعداد پخش" : "Total Plays"}
                </div>
              </div>

              <div className="rounded-2xl p-3 bg-black/[0.04] dark:bg-white/[0.055] border border-black/[0.07] dark:border-white/[0.1] shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]">
                <SparkleIcon size={16} className="text-[var(--sf-text)] opacity-65 mb-1.5" aria-hidden="true" />
                <div className="text-[15.5px] font-black leading-tight tabular-nums">
                  {formatNum(summary.uniqueArtists)}
                </div>
                <div className="text-[10.5px] text-[var(--sf-muted)] mt-0.5">
                  {isFa ? "خواننده" : "Artists"}
                </div>
              </div>
            </div>

            {/* Empty State or #1 Top Artist + Ranked Artists */}
            {summary.totalPlays === 0 && summary.totalSeconds === 0 ? (
              <div className="rounded-3xl bg-black/[0.035] dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/[0.08] p-6 text-center space-y-2">
                <MusicNotesIcon size={28} className="mx-auto text-[var(--sf-text)] opacity-60" aria-hidden="true" />
                <p className="text-[14px] font-semibold">
                  {isFa
                    ? "هنوز داده‌ای برای این بازه ثبت نشده است"
                    : "No listening data recorded for this period yet"}
                </p>
                <p className="text-[12px] text-[var(--sf-muted)]">
                  {isFa
                    ? "با پخش آهنگ‌ها، آمار دقیق دقیقه‌ها و خواننده‌های محبوبتان به‌صورت خودکار ثبت می‌شود."
                    : "Play a few tracks and your minutes and top artists will appear here."}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {/* #1 Top Artist Highlight */}
                {topArtist && (
                  <div className="rounded-3xl p-3.5 bg-black/[0.045] dark:bg-white/[0.065] border border-black/[0.08] dark:border-white/[0.12] flex items-center gap-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]">
                    <div className="h-14 w-14 rounded-2xl overflow-hidden shadow-md shrink-0 border border-black/[0.06] dark:border-white/15">
                      <OptimizedTrackImage
                        src={topArtist.coverUrl || topArtistTrack?.coverUrl}
                        trackId={topArtistTrack?.trackId}
                        trackTitle={topArtistTrack?.title}
                        artistName={topArtist.displayName}
                        accentColor={topArtistTrack?.accentColor}
                        alt={topArtist.displayName}
                        className="h-full w-full object-cover"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-[10.5px] font-bold uppercase tracking-wider text-[var(--sf-muted)]">
                        {isFa ? "خواننده اول شما" : "#1 Top Artist"}
                      </div>
                      <div dir="auto" className="text-[16px] font-black truncate">
                        {pickText(topArtist.displayName, topArtist.displayNameFa)}
                      </div>
                      <div className="text-[11.5px] text-[var(--sf-muted)] tabular-nums">
                        {formatNum(topArtist.plays)} {isFa ? "پخش" : "plays"}
                        {topArtist.seconds > 0 ? ` • ${formatListeningDuration(topArtist.seconds, lang)}` : ""}
                      </div>
                    </div>
                  </div>
                )}

                {/* Other Top Artists */}
                {summary.topArtists.length > 1 && (
                  <div className="flex flex-wrap gap-1.5">
                    {summary.topArtists.slice(1, 7).map((art, i) => (
                      <span
                        key={art.key}
                        className="px-3 py-1.5 rounded-full text-[11.5px] font-semibold bg-black/[0.045] dark:bg-white/[0.07] border border-black/[0.06] dark:border-white/[0.09]"
                      >
                        #{formatNum(i + 2)} {pickText(art.displayName, art.displayNameFa)} (
                        {formatNum(art.plays)})
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </dialog>
  );
}
