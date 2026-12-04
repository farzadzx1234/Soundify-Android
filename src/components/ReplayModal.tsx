"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ClockIcon,
  FlameIcon,
  MusicNotesIcon,
  PlayIcon,
  ShareNetworkIcon,
  SparkleIcon,
  TrophyIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useI18n } from "@/context/I18nContext";
import { useOptionalPlayer } from "@/context/PlayerContext";
import { isAndroidNative, registerBackButtonHandler } from "@/lib/androidBridge";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import {
  getAvailableReplayMonths,
  getListeningProfile,
  getReplaySummary,
  REPLAY_OPEN_EVENT,
  type ReplayPeriod,
  type ReplaySummary,
} from "@/lib/listeningPersonalization";
import { saveNativeStoryImage, shareNativeMediaFile } from "@/lib/mediaExport";
import { Button, GlassSegmented } from "./GlassControls";

function formatListeningDuration(totalSec: number, lang: "fa" | "en"): string {
  const mins = Math.max(0, Math.round(totalSec / 60));
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (lang === "fa") {
    const toFa = (n: number) => String(n).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)] || d);
    if (hours > 0) {
      return `${toFa(hours)} ساعت${remMins > 0 ? ` و ${toFa(remMins)} دقیقه` : ""}`;
    }
    return `${toFa(mins)} دقیقه`;
  }
  if (hours > 0) return `${hours}h ${remMins}m`;
  return `${mins} min`;
}

async function renderReplayCardPng(summary: ReplaySummary, lang: "fa" | "en"): Promise<string> {
  const W = 1080;
  const H = 1920;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");

  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, "#121329");
  grad.addColorStop(0.5, "#1f1235");
  grad.addColorStop(1, "#090a12");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Subtle decorative glow orb
  const orb = ctx.createRadialGradient(540, 420, 40, 540, 420, 520);
  orb.addColorStop(0, "rgba(129, 140, 248, 0.34)");
  orb.addColorStop(1, "rgba(129, 140, 248, 0)");
  ctx.fillStyle = orb;
  ctx.fillRect(0, 0, W, H);

  ctx.textBaseline = "top";
  ctx.fillStyle = "#a5b4fc";
  ctx.font = "800 38px system-ui, sans-serif";
  ctx.fillText("SOUNDIFY REPLAY", 90, 140);

  ctx.fillStyle = "#ffffff";
  ctx.font = "900 72px system-ui, sans-serif";
  ctx.fillText(summary.periodLabel, 90, 200);

  // Big stats box
  ctx.fillStyle = "rgba(255,255,255,0.08)";
  ctx.strokeStyle = "rgba(255,255,255,0.16)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(90, 340, W - 180, 250, 42);
  ctx.fill();
  ctx.stroke();

  const totalMin = Math.round(summary.totalSeconds / 60);
  ctx.fillStyle = "#ffffff";
  ctx.font = "900 84px system-ui, sans-serif";
  ctx.fillText(`${totalMin} min`, 140, 390);
  ctx.fillStyle = "rgba(255,255,255,0.72)";
  ctx.font = "600 32px system-ui, sans-serif";
  ctx.fillText(`${summary.totalPlays} plays  •  ${summary.uniqueArtists} artists`, 140, 498);

  let y = 660;
  if (summary.topArtists[0]) {
    ctx.fillStyle = "#f9a8d4";
    ctx.font = "700 30px system-ui, sans-serif";
    ctx.fillText(lang === "fa" ? "#1 TOP ARTIST" : "TOP ARTIST", 90, y);
    y += 46;
    ctx.fillStyle = "#ffffff";
    ctx.font = "900 58px system-ui, sans-serif";
    ctx.fillText(summary.topArtists[0].displayName, 90, y, W - 180);
    y += 110;
  }

  ctx.fillStyle = "#818cf8";
  ctx.font = "700 30px system-ui, sans-serif";
  ctx.fillText("TOP TRACKS", 90, y);
  y += 58;

  summary.topTracks.slice(0, 5).forEach((tr, idx) => {
    ctx.fillStyle = idx === 0 ? "#ffffff" : "rgba(255,255,255,0.85)";
    ctx.font = "800 40px system-ui, sans-serif";
    ctx.fillText(`${idx + 1}. ${tr.title}`, 90, y, W - 180);
    y += 52;
    ctx.fillStyle = "rgba(255,255,255,0.6)";
    ctx.font = "500 28px system-ui, sans-serif";
    ctx.fillText(`${tr.artistName} • ${Math.max(1, Math.round(tr.seconds / 60))}m`, 140, y, W - 230);
    y += 66;
  });

  ctx.fillStyle = "rgba(255,255,255,0.75)";
  ctx.font = "700 32px system-ui, sans-serif";
  ctx.fillText("Soundify Android", 90, H - 140);

  return canvas.toDataURL("image/png");
}

export function ReplayModal() {
  const { lang, dir, pickText, formatNum } = useI18n();
  const player = useOptionalPlayer();
  const isFa = lang === "fa";

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [open, setOpen] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [period, setPeriod] = useState<ReplayPeriod>("month");
  const [selectedMonth, setSelectedMonth] = useState<string | undefined>(undefined);
  const [availableMonths, setAvailableMonths] = useState<string[]>([]);
  const [sharing, setSharing] = useState(false);

  useEffect(() => {
    const onOpen = () => {
      const months = getAvailableReplayMonths();
      setAvailableMonths(months);
      setSelectedMonth((prev) => prev || months[0]);
      setRefreshTick((v) => v + 1);
      setOpen(true);
    };
    window.addEventListener(REPLAY_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(REPLAY_OPEN_EVENT, onOpen);
  }, []);

  useEffect(() => {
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
      setOpen(false);
      return true;
    });
  }, [open]);

  const summary = useMemo(() => {
    void refreshTick;
    return getReplaySummary(period, selectedMonth, lang);
  }, [lang, period, selectedMonth, refreshTick]);

  const handlePlayTopTrack = useCallback(
    (trackId: string) => {
      if (!player) return;
      const profile = getListeningProfile();
      const snapshot = profile.tracks[trackId]?.trackSnapshot;
      if (snapshot) {
        void triggerHapticFeedback("tap");
        void player.playTrack(snapshot);
        setOpen(false);
      }
    },
    [player],
  );

  const handleShareCard = useCallback(async () => {
    if (sharing) return;
    void triggerHapticFeedback("tap");
    setSharing(true);
    try {
      const png = await renderReplayCardPng(summary, lang);
      if (isAndroidNative()) {
        const res = await saveNativeStoryImage(png, `Soundify_Replay_${summary.period}_${Date.now()}.png`);
        if (res.filePath) {
          await shareNativeMediaFile(res.filePath, "image/png", `Soundify Replay • ${summary.periodLabel}`);
        }
      } else {
        const a = document.createElement("a");
        a.href = png;
        a.download = `soundify-replay-${summary.period}.png`;
        a.click();
      }
    } finally {
      setSharing(false);
    }
  }, [lang, sharing, summary]);

  const topArtist = summary.topArtists[0];
  const topTrack = summary.topTracks[0];

  return (
    <dialog
      ref={dialogRef}
      dir={dir}
      className="sf-picker-dialog"
      aria-label="Soundify Replay"
      onCancel={(e) => {
        e.preventDefault();
        setOpen(false);
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) setOpen(false);
      }}
    >
      {open && (
        <div
          className="sf-picker-sheet w-full max-w-[500px] max-h-[90dvh] overflow-y-auto overscroll-contain rounded-t-[28px] sm:rounded-[28px] bg-white/96 dark:bg-[#13141b]/96 border border-black/[0.08] dark:border-white/[0.12] shadow-[0_24px_72px_rgba(0,0,0,0.52)] px-5 pt-4 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] text-[var(--sf-text)]"
          onClick={(e) => e.stopPropagation()}
        >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-black/15 dark:bg-white/20 sm:hidden" />

        {/* Header */}
        <div className="flex items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="h-10 w-10 rounded-2xl bg-gradient-to-br from-indigo-500 to-fuchsia-500 text-white flex items-center justify-center shrink-0 shadow-md">
              <TrophyIcon size={20} weight="duotone" />
            </span>
            <div className="min-w-0">
              <h2 className="text-[17px] font-black tracking-tight truncate">
                Soundify Replay
              </h2>
              <p className="text-[11.5px] text-[var(--sf-muted)] truncate">
                {isFa ? "خلاصه هوشمند عادت‌های شنیداری شما" : "Your personal listening highlights"}
              </p>
            </div>
          </div>
          <Button
            variant="ghost"
            icon={<XIcon size={18} weight="bold" />}
            onClick={() => setOpen(false)}
            aria-label={isFa ? "بستن" : "Close"}
          />
        </div>

        {/* Period Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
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

        {/* Stat Bento Row */}
        <div className="grid grid-cols-3 gap-2.5 mb-4">
          <div className="rounded-2xl p-3 bg-gradient-to-br from-indigo-500/15 to-purple-500/10 border border-indigo-500/20">
            <ClockIcon size={18} className="text-indigo-500 mb-1" />
            <div className="text-[14px] font-black leading-tight">
              {formatListeningDuration(summary.totalSeconds, lang)}
            </div>
            <div className="text-[10.5px] text-[var(--sf-muted)] mt-0.5">
              {isFa ? "مدت شنیدن" : "Time Listened"}
            </div>
          </div>

          <div className="rounded-2xl p-3 bg-gradient-to-br from-rose-500/15 to-amber-500/10 border border-rose-500/20">
            <FlameIcon size={18} className="text-rose-500 mb-1" />
            <div className="text-[16px] font-black leading-tight">
              {formatNum(summary.totalPlays)}
            </div>
            <div className="text-[10.5px] text-[var(--sf-muted)] mt-0.5">
              {isFa ? "تعداد پخش" : "Total Plays"}
            </div>
          </div>

          <div className="rounded-2xl p-3 bg-gradient-to-br from-emerald-500/15 to-teal-500/10 border border-emerald-500/20">
            <SparkleIcon size={18} className="text-emerald-500 mb-1" />
            <div className="text-[16px] font-black leading-tight">
              {formatNum(summary.uniqueArtists)}
            </div>
            <div className="text-[10.5px] text-[var(--sf-muted)] mt-0.5">
              {isFa ? "خواننده متنوع" : "Artists"}
            </div>
          </div>
        </div>

        {/* Empty State */}
        {summary.totalPlays === 0 && summary.totalSeconds === 0 ? (
          <div className="rounded-3xl bg-black/[0.035] dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/[0.08] p-6 text-center space-y-2 mb-4">
            <MusicNotesIcon size={28} className="mx-auto text-[var(--sf-accent)] opacity-80" />
            <p className="text-[14px] font-semibold">
              {isFa
                ? "هنوز داده‌ای برای این بازه ثبت نشده است"
                : "No listening data recorded for this period yet"}
            </p>
            <p className="text-[12px] text-[var(--sf-muted)]">
              {isFa
                ? "با پخش آهنگ‌ها، آمار دقیق دقیقه‌ها و خواننده‌های محبوبتان به‌صورت خودکار ثبت می‌شود."
                : "Play a few tracks and your minutes, top artists, and top tracks will appear here."}
            </p>
          </div>
        ) : (
          <div className="space-y-4 mb-4">
            {/* #1 Top Artist Highlight */}
            {topArtist && (
              <div className="rounded-3xl p-4 bg-gradient-to-r from-indigo-500/14 via-fuchsia-500/12 to-transparent border border-black/[0.07] dark:border-white/[0.1] flex items-center gap-3.5">
                {topArtist.coverUrl ? (
                  <img
                    src={topArtist.coverUrl}
                    alt={topArtist.displayName}
                    className="h-14 w-14 rounded-2xl object-cover shadow-md shrink-0"
                  />
                ) : (
                  <div className="h-14 w-14 rounded-2xl bg-[var(--sf-accent)]/20 flex items-center justify-center shrink-0">
                    <TrophyIcon size={24} className="text-[var(--sf-accent)]" />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="text-[10.5px] font-bold uppercase tracking-wider text-[var(--sf-accent)]">
                    {isFa ? "خواننده اول شما" : "#1 Top Artist"}
                  </div>
                  <div className="text-[16px] font-black truncate">
                    {pickText(topArtist.displayName, topArtist.displayNameFa)}
                  </div>
                  <div className="text-[11.5px] text-[var(--sf-muted)]">
                    {formatNum(topArtist.plays)} {isFa ? "پخش" : "plays"} •{" "}
                    {formatListeningDuration(topArtist.seconds, lang)}
                  </div>
                </div>
              </div>
            )}

            {/* Top Tracks List */}
            {summary.topTracks.length > 0 && (
              <div className="rounded-3xl bg-black/[0.03] dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/[0.08] p-3.5">
                <div className="flex items-center justify-between mb-2.5 px-1">
                  <h3 className="text-[13px] font-bold">
                    {isFa ? "پربازدیدترین آهنگ‌ها" : "Top Tracks"}
                  </h3>
                  {topTrack && (
                    <span className="text-[11px] text-[var(--sf-muted)]">
                      {isFa ? "برای پخش ضربه بزنید" : "Tap to play"}
                    </span>
                  )}
                </div>
                <div className="space-y-1.5">
                  {summary.topTracks.slice(0, 5).map((tr, idx) => (
                    <button
                      key={tr.trackId}
                      type="button"
                      onClick={() => handlePlayTopTrack(tr.trackId)}
                      className="w-full min-h-[48px] px-2.5 py-1.5 rounded-2xl flex items-center gap-3 text-start hover:bg-black/[0.045] dark:hover:bg-white/[0.07] transition-colors cursor-pointer"
                    >
                      <span className="w-5 text-center text-[12px] font-black text-[var(--sf-muted)] tabular-nums">
                        {formatNum(idx + 1)}
                      </span>
                      {tr.coverUrl ? (
                        <img
                          src={tr.coverUrl}
                          alt={tr.title}
                          className="h-10 w-10 rounded-xl object-cover shrink-0"
                        />
                      ) : (
                        <div className="h-10 w-10 rounded-xl bg-black/10 dark:bg-white/10 shrink-0" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-bold truncate">
                          {pickText(tr.title, tr.titleFa)}
                        </div>
                        <div className="text-[11px] text-[var(--sf-muted)] truncate">
                          {pickText(tr.artistName, tr.artistNameFa)} • {formatNum(tr.plays)}{" "}
                          {isFa ? "بار" : "plays"}
                        </div>
                      </div>
                      <PlayIcon size={15} weight="fill" className="text-[var(--sf-accent)] shrink-0" />
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Top Artists Chips & Top Genres */}
            {summary.topArtists.length > 1 && (
              <div className="flex flex-wrap gap-1.5">
                {summary.topArtists.slice(1, 6).map((art, i) => (
                  <span
                    key={art.key}
                    className="px-3 py-1.5 rounded-full text-[11.5px] font-semibold bg-black/[0.045] dark:bg-white/[0.07] border border-black/[0.05] dark:border-white/[0.08]"
                  >
                    #{formatNum(i + 2)} {pickText(art.displayName, art.displayNameFa)} (
                    {formatNum(art.plays)})
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Share Card Button */}
        <Button
          variant="filled"
          tint="#4f46e5"
          disabled={sharing || (summary.totalPlays === 0 && summary.totalSeconds === 0)}
          icon={<ShareNetworkIcon size={17} weight="bold" />}
          onClick={() => void handleShareCard()}
          className="w-full"
        >
          {sharing
            ? isFa
              ? "در حال ساخت کارت..."
              : "Generating Card..."
            : isFa
              ? "ساخت و اشتراک کارت Replay"
              : "Share Replay Story Card"}
        </Button>
        </div>
      )}
    </dialog>
  );
}
