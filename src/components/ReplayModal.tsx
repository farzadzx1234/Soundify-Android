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

function loadBitmap(src: string): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    if (!src.startsWith("data:") && !src.startsWith("/")) {
      img.crossOrigin = "anonymous";
    }
    const timer = window.setTimeout(() => resolve(null), 4000);
    img.onload = () => {
      window.clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      resolve(null);
    };
    img.src = src;
  });
}

async function renderReplayCardPng(summary: ReplaySummary, lang: "fa" | "en"): Promise<string> {
  if (typeof document !== "undefined" && document.fonts?.ready) {
    try {
      await document.fonts.ready;
    } catch {}
  }

  const W = 1080;
  const H = 1920;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");

  const fontFamily = '"SF Arabic Pro", "IRANYekanXVF", system-ui, -apple-system, sans-serif';

  // Deep Apple Obsidian canvas with clean neutral radial illumination
  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, "#0a0a0d");
  grad.addColorStop(0.55, "#111217");
  grad.addColorStop(1, "#060608");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  const orb = ctx.createRadialGradient(540, 380, 30, 540, 380, 620);
  orb.addColorStop(0, "rgba(255, 255, 255, 0.14)");
  orb.addColorStop(0.5, "rgba(255, 255, 255, 0.04)");
  orb.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = orb;
  ctx.fillRect(0, 0, W, H);

  ctx.textBaseline = "top";
  ctx.fillStyle = "rgba(255,255,255,0.62)";
  ctx.font = `700 32px ${fontFamily}`;
  ctx.fillText("SOUNDIFY REPLAY", 88, 136);

  ctx.fillStyle = "#ffffff";
  ctx.font = `900 70px ${fontFamily}`;
  ctx.fillText(summary.periodLabel, 88, 190, W - 176);

  // Frosted monochrome summary box
  ctx.fillStyle = "rgba(255,255,255,0.075)";
  ctx.strokeStyle = "rgba(255,255,255,0.18)";
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.roundRect(88, 326, W - 176, 236, 40);
  ctx.fill();
  ctx.stroke();

  const durationText = formatListeningDuration(summary.totalSeconds, lang);
  ctx.fillStyle = "#ffffff";
  ctx.font = `900 76px ${fontFamily}`;
  ctx.fillText(durationText, 136, 372, W - 272);

  ctx.fillStyle = "rgba(255,255,255,0.72)";
  ctx.font = `600 30px ${fontFamily}`;
  const subStats =
    lang === "fa"
      ? `${summary.totalPlays} پخش  •  ${summary.uniqueArtists} خواننده`
      : `${summary.totalPlays} plays  •  ${summary.uniqueArtists} artists`;
  ctx.fillText(subStats, 136, 476, W - 272);

  let y = 636;
  if (summary.topArtists[0]) {
    ctx.fillStyle = "rgba(255,255,255,0.58)";
    ctx.font = `700 28px ${fontFamily}`;
    ctx.fillText(lang === "fa" ? "#۱ خواننده اول شما" : "#1 TOP ARTIST", 88, y);
    y += 44;
    ctx.fillStyle = "#ffffff";
    ctx.font = `900 54px ${fontFamily}`;
    ctx.fillText(summary.topArtists[0].displayName, 88, y, W - 176);
    y += 108;
  }

  ctx.fillStyle = "rgba(255,255,255,0.58)";
  ctx.font = `700 28px ${fontFamily}`;
  ctx.fillText(lang === "fa" ? "پربازدیدترین آهنگ‌ها" : "TOP TRACKS", 88, y);
  y += 56;

  summary.topTracks.slice(0, 5).forEach((tr, idx) => {
    ctx.fillStyle = idx === 0 ? "#ffffff" : "rgba(255,255,255,0.88)";
    ctx.font = `800 38px ${fontFamily}`;
    ctx.fillText(`${idx + 1}. ${tr.title}`, 88, y, W - 176);
    y += 52;
    ctx.fillStyle = "rgba(255,255,255,0.58)";
    ctx.font = `500 26px ${fontFamily}`;
    const trackTime = tr.seconds >= 60 ? `${Math.round(tr.seconds / 60)}m` : `${Math.max(1, Math.round(tr.seconds))}s`;
    ctx.fillText(`${tr.artistName} • ${tr.plays} ${lang === "fa" ? "پخش" : "plays"} • ${trackTime}`, 136, y, W - 224);
    y += 66;
  });

  // Brand footer with Soundify icon
  const logoImg = await loadBitmap("/images/logo-icon-white.png");
  const footerY = H - 150;
  if (logoImg) {
    ctx.drawImage(logoImg, 88, footerY, 46, 46);
    ctx.fillStyle = "rgba(255,255,255,0.84)";
    ctx.font = `700 32px ${fontFamily}`;
    ctx.fillText("Soundify", 150, footerY + 6);
  } else {
    ctx.fillStyle = "rgba(255,255,255,0.84)";
    ctx.font = `700 32px ${fontFamily}`;
    ctx.fillText("Soundify", 88, footerY + 6);
  }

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
  const topArtistTrack = useMemo(() => {
    if (!topArtist) return undefined;
    return summary.topTracks.find((tr) => tr.canonicalArtistKey === topArtist.key) ?? summary.topTracks[0];
  }, [summary.topTracks, topArtist]);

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
          className="sf-picker-sheet w-full max-w-[500px] max-h-[90dvh] overflow-y-auto overscroll-contain rounded-t-[28px] sm:rounded-[28px] bg-white/96 dark:bg-[#121215]/96 border border-black/[0.08] dark:border-white/[0.12] shadow-[0_24px_72px_rgba(0,0,0,0.52)] px-5 pt-4 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] text-[var(--sf-text)]"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-black/15 dark:bg-white/20 sm:hidden" />

          {/* Header */}
          <div className="flex items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="h-10 w-10 rounded-2xl bg-black/[0.06] dark:bg-white/[0.1] border border-black/[0.06] dark:border-white/[0.12] text-[var(--sf-text)] flex items-center justify-center shrink-0">
                <TrophyIcon size={19} weight="bold" aria-hidden="true" />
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

          {/* Monochrome Apple Glass Stat Bento Row */}
          <div className="grid grid-cols-3 gap-2.5 mb-4">
            <div className="rounded-2xl p-3 bg-black/[0.04] dark:bg-white/[0.055] border border-black/[0.07] dark:border-white/[0.1] shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]">
              <ClockIcon size={17} className="text-[var(--sf-text)] opacity-65 mb-1.5" aria-hidden="true" />
              <div className="text-[14.5px] font-black leading-tight tabular-nums truncate">
                {formatListeningDuration(summary.totalSeconds, lang)}
              </div>
              <div className="text-[10.5px] text-[var(--sf-muted)] mt-0.5">
                {isFa ? "مدت شنیدن" : "Time Listened"}
              </div>
            </div>

            <div className="rounded-2xl p-3 bg-black/[0.04] dark:bg-white/[0.055] border border-black/[0.07] dark:border-white/[0.1] shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]">
              <FlameIcon size={17} className="text-[var(--sf-text)] opacity-65 mb-1.5" aria-hidden="true" />
              <div className="text-[16px] font-black leading-tight tabular-nums">
                {formatNum(summary.totalPlays)}
              </div>
              <div className="text-[10.5px] text-[var(--sf-muted)] mt-0.5">
                {isFa ? "تعداد پخش" : "Total Plays"}
              </div>
            </div>

            <div className="rounded-2xl p-3 bg-black/[0.04] dark:bg-white/[0.055] border border-black/[0.07] dark:border-white/[0.1] shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]">
              <SparkleIcon size={17} className="text-[var(--sf-text)] opacity-65 mb-1.5" aria-hidden="true" />
              <div className="text-[16px] font-black leading-tight tabular-nums">
                {formatNum(summary.uniqueArtists)}
              </div>
              <div className="text-[10.5px] text-[var(--sf-muted)] mt-0.5">
                {isFa ? "خواننده" : "Artists"}
              </div>
            </div>
          </div>

          {/* Empty State */}
          {summary.totalPlays === 0 && summary.totalSeconds === 0 ? (
            <div className="rounded-3xl bg-black/[0.035] dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/[0.08] p-6 text-center space-y-2 mb-4">
              <MusicNotesIcon size={28} className="mx-auto text-[var(--sf-text)] opacity-60" aria-hidden="true" />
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
            <div className="space-y-3.5 mb-4">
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
                    <div className="text-[16px] font-black truncate">
                      {pickText(topArtist.displayName, topArtist.displayNameFa)}
                    </div>
                    <div className="text-[11.5px] text-[var(--sf-muted)] tabular-nums">
                      {formatNum(topArtist.plays)} {isFa ? "پخش" : "plays"}
                      {topArtist.seconds > 0 ? ` • ${formatListeningDuration(topArtist.seconds, lang)}` : ""}
                    </div>
                  </div>
                </div>
              )}

              {/* Top Tracks List */}
              {summary.topTracks.length > 0 && (
                <div className="rounded-3xl bg-black/[0.03] dark:bg-white/[0.045] border border-black/[0.06] dark:border-white/[0.09] p-3.5">
                  <div className="flex items-center justify-between mb-2 px-1">
                    <h3 className="text-[13px] font-bold">
                      {isFa ? "پربازدیدترین آهنگ‌ها" : "Top Tracks"}
                    </h3>
                    <span className="text-[11px] text-[var(--sf-muted)]">
                      {isFa ? "برای پخش ضربه بزنید" : "Tap to play"}
                    </span>
                  </div>
                  <div className="space-y-1">
                    {summary.topTracks.slice(0, 5).map((tr, idx) => (
                      <button
                        key={tr.trackId}
                        type="button"
                        onClick={() => handlePlayTopTrack(tr.trackId)}
                        className="w-full min-h-[50px] px-2 py-1.5 rounded-2xl flex items-center gap-3 text-start hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:scale-[0.985] transition-all cursor-pointer"
                      >
                        <span className="w-5 text-center text-[12px] font-black text-[var(--sf-muted)] tabular-nums shrink-0">
                          {formatNum(idx + 1)}
                        </span>
                        <div className="h-10 w-10 rounded-xl overflow-hidden shrink-0 border border-black/[0.06] dark:border-white/10">
                          <OptimizedTrackImage
                            src={tr.coverUrl}
                            trackId={tr.trackId}
                            trackTitle={tr.title}
                            artistName={tr.artistName}
                            accentColor={tr.accentColor}
                            alt={tr.title}
                            className="h-full w-full object-cover"
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-bold truncate">
                            {pickText(tr.title, tr.titleFa)}
                          </div>
                          <div className="text-[11px] text-[var(--sf-muted)] truncate">
                            {pickText(tr.artistName, tr.artistNameFa)} • {formatNum(tr.plays)}{" "}
                            {isFa ? "بار" : "plays"}
                          </div>
                        </div>
                        <PlayIcon size={15} weight="fill" className="text-[var(--sf-text)] opacity-70 shrink-0" aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Top Artists Chips */}
              {summary.topArtists.length > 1 && (
                <div className="flex flex-wrap gap-1.5">
                  {summary.topArtists.slice(1, 6).map((art, i) => (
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

          {/* Share Card Button — Explicit Monochrome High-Contrast Apple CTA */}
          <button
            type="button"
            disabled={sharing || (summary.totalPlays === 0 && summary.totalSeconds === 0)}
            onClick={() => void handleShareCard()}
            className="sf-btn sf-btn-filled w-full min-h-[48px] px-5 py-2.5 rounded-full inline-flex items-center justify-center gap-2 text-sm font-semibold bg-slate-950 text-white dark:bg-white dark:text-slate-950 shadow-[0_6px_18px_rgba(0,0,0,0.22)] hover:opacity-92 active:scale-[0.96] transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <ShareNetworkIcon size={17} weight="bold" aria-hidden="true" />
            <span>
              {sharing
                ? isFa
                  ? "در حال ساخت کارت..."
                  : "Generating Card..."
                : isFa
                  ? "ساخت و اشتراک کارت Replay"
                  : "Share Replay Story Card"}
            </span>
          </button>
        </div>
      )}
    </dialog>
  );
}
