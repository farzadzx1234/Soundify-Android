"use client";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  CheckCircleIcon,
  DownloadSimpleIcon,
  ImageIcon,
  PauseIcon,
  PlayIcon,
  ShareNetworkIcon,
  VideoCameraIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useI18n } from "@/context/I18nContext";
import { useOptionalPlayer } from "@/context/PlayerContext";
import { syncAndroidSystemBarsStyle, useTheme } from "@/context/ThemeContext";
import { api, getApiToken } from "@/lib/api";
import { isAndroidNative, registerBackButtonHandler } from "@/lib/androidBridge";
import { resolveLocalDeviceAudioUri } from "@/lib/downloadManager";
import { triggerHapticFeedback } from "@/lib/hapticFeedback";
import { formatDuration } from "@/lib/lrc";
import { useSmoothSheetMotion } from "@/lib/useSmoothSheetMotion";
import {
  computeClipWindowForLines,
  getMaxSelectableLyricsForDuration,
  hasRtlCharacters,
  renderLyricStoryCardPng,
  selectLyricIndicesForDuration,
  type StoryClipDurationSec,
  type StoryLyricLineInput,
  type StoryThemeId,
} from "@/lib/lyricStoryRenderer";
import {
  exportNativeLyricVideo,
  fetchNativeImageAsDataUrl,
  getCachedLocalDeviceCoverDataUrl,
  saveNativeStoryImage,
  shareNativeMediaFile,
  subscribeLyricVideoProgress,
} from "@/lib/mediaExport";
import { getVerifiedPlayableStream } from "@/lib/verifiedStreamCache";
import type { LyricLine, Track } from "@/lib/types";
import { Button, GlassSegmented, Switch } from "./GlassControls";
import { OptimizedTrackImage } from "./OptimizedTrackImage";

export interface LyricShareStudioModalProps {
  open: boolean;
  onClose: () => void;
  track: Track;
  lyrics: LyricLine[];
  translatedLines?: string[];
  initialActiveIndex?: number;
}

const THEME_ITEMS: Array<{ id: StoryThemeId; labelFa: string; labelEn: string; dot: string }> = [
  { id: "glass", labelFa: "شیشه‌ای", labelEn: "Glass", dot: "bg-white/30 ring-1 ring-white/60 backdrop-blur-sm" },
  { id: "vibrant", labelFa: "پرنور", labelEn: "Vibrant", dot: "bg-gradient-to-tr from-rose-500 via-fuchsia-500 to-amber-400" },
  { id: "obsidian", labelFa: "تیره", labelEn: "Obsidian", dot: "bg-[#050507] ring-1 ring-white/40" },
  { id: "minimal", labelFa: "مینیمال", labelEn: "Minimal", dot: "bg-[#fafafa] ring-1 ring-black/25" },
];

const PERSIAN_DIGITS = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"];
function toPersianDigits(value: number): string {
  return String(value).replace(/\d/g, (d) => PERSIAN_DIGITS[Number(d)] ?? d);
}

export function LyricShareStudioModal(props: LyricShareStudioModalProps) {
  if (!props.open || typeof document === "undefined") return null;
  return <LyricShareStudioModalContent {...props} />;
}

function LyricShareStudioModalContent({
  onClose,
  track,
  lyrics,
  translatedLines = [],
  initialActiveIndex = 0,
}: LyricShareStudioModalProps) {
  const { lang, dir } = useI18n();
  const { resolved } = useTheme();
  const player = useOptionalPlayer();
  const isFa = lang === "fa";
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    if (resolved === "light") {
      syncAndroidSystemBarsStyle(false, "NavigationBar");
      return () => {
        const playerExpanded = document.documentElement.getAttribute("data-player-expanded") === "true";
        syncAndroidSystemBarsStyle(playerExpanded, "NavigationBar");
      };
    }
  }, [resolved]);

  const [clipSec, setClipSec] = useState<StoryClipDurationSec>(15);
  const [selectedIndices, setSelectedIndices] = useState<number[]>(() =>
    selectLyricIndicesForDuration(lyrics, initialActiveIndex >= 0 ? initialActiveIndex : 0, 15),
  );
  const [theme, setTheme] = useState<StoryThemeId>("glass");
  const [offsetAdjustMs, setOffsetAdjustMs] = useState(0);
  const [includeTranslation, setIncludeTranslation] = useState(true);

  const [busyMode, setBusyMode] = useState<null | "png" | "mp4">(null);
  const [videoProgress, setVideoProgress] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [exportedResult, setExportedResult] = useState<{
    kind: "png" | "mp4";
    filePath?: string;
    dataUrl?: string;
    gallerySaved?: boolean;
  } | null>(null);

  const hasTranslations = useMemo(
    () => translatedLines.some((line) => Boolean(line && line.trim())),
    [translatedLines],
  );

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      try {
        dialog.showModal();
      } catch {
        try {
          dialog.setAttribute("open", "true");
        } catch {}
      }
    }
    return () => {
      if (dialog?.open) {
        try {
          dialog.close();
        } catch {}
      }
    };
  }, []);

  const {
    sheetRef,
    backdropRef,
    isClosing,
    requestClose,
    dragHandlers,
  } = useSmoothSheetMotion({
    isOpen: true,
    canDismiss: !busyMode,
    onDismissComplete: onClose,
    dialogRef,
    scrollSelector: '[data-sheet-scroll="true"]',
  });

  useEffect(() => {
    return registerBackButtonHandler(() => {
      if (!busyMode) requestClose();
      return true;
    });
  }, [busyMode, requestClose]);

  useEffect(() => {
    if (busyMode !== "mp4") return;
    return subscribeLyricVideoProgress((ev) => {
      setVideoProgress(Math.max(0, Math.min(100, ev.progress)));
    });
  }, [busyMode]);

  const selectedLines: StoryLyricLineInput[] = useMemo(() => {
    const sorted = [...selectedIndices].sort((a, b) => a - b);
    const out: StoryLyricLineInput[] = [];
    for (const idx of sorted) {
      const line = lyrics[idx];
      if (!line) continue;
      const tr = includeTranslation && hasTranslations ? translatedLines[idx] : undefined;
      out.push({
        timeMs: line.timeMs,
        text: line.text,
        translation: tr,
      });
    }
    return out;
  }, [hasTranslations, includeTranslation, lyrics, selectedIndices, translatedLines]);

  const clipWindow = useMemo(() => {
    const sortedIndices = [...selectedIndices].sort((a, b) => a - b);
    const lastIdx = sortedIndices.length > 0 ? sortedIndices[sortedIndices.length - 1] : -1;
    const nextUnselectedMs = lastIdx >= 0 && lyrics[lastIdx + 1] ? lyrics[lastIdx + 1].timeMs : -1;
    const base = computeClipWindowForLines(selectedLines, clipSec, track.durationSec, nextUnselectedMs);
    const shiftedStart = Math.max(0, base.startMs + offsetAdjustMs);
    const maxStart =
      track.durationSec > 0
        ? Math.max(0, Math.round(track.durationSec * 1000) - base.durationMs)
        : shiftedStart;
    return {
      startMs: Math.min(shiftedStart, maxStart),
      durationMs: base.durationMs,
    };
  }, [clipSec, lyrics, offsetAdjustMs, selectedIndices, selectedLines, track.durationSec]);

  const resolvedCover = useMemo(() => {
    return getCachedLocalDeviceCoverDataUrl(track.id) || track.coverUrl || undefined;
  }, [track.coverUrl, track.id]);

  const maxSelectableLines = getMaxSelectableLyricsForDuration(clipSec);

  const handleClipDurationChange = useCallback(
    (nextSec: StoryClipDurationSec) => {
      void triggerHapticFeedback("selection");
      setClipSec(nextSec);
      setOffsetAdjustMs(0);
      if (!lyrics.length) return;
      const anchorIdx = selectedIndices.length ? Math.min(...selectedIndices) : Math.max(0, initialActiveIndex);
      const nextIndices = selectLyricIndicesForDuration(lyrics, anchorIdx, nextSec);
      if (nextIndices.length > 0) {
        setSelectedIndices(nextIndices);
      }
    },
    [initialActiveIndex, lyrics, selectedIndices],
  );

  const toggleLineSelection = useCallback((index: number) => {
    void triggerHapticFeedback("selection");
    setSelectedIndices((prev) => {
      if (prev.includes(index)) {
        if (prev.length <= 1) return prev;
        return prev.filter((i) => i !== index);
      }
      const next = [...prev, index].sort((a, b) => a - b);
      if (next.length > maxSelectableLines) {
        return next.slice(next.length - maxSelectableLines);
      }
      return next;
    });
  }, [maxSelectableLines]);

  const handlePreviewAudioClip = useCallback(() => {
    if (!player || player.currentTrack?.id !== track.id) return;
    void triggerHapticFeedback("tap");
    if (player.isPlaying) {
      const currentPosMs = (player.getCurrentTime?.() ?? 0) * 1000;
      const withinClip =
        currentPosMs >= Math.max(0, clipWindow.startMs - 500) &&
        currentPosMs <= clipWindow.startMs + clipWindow.durationMs;
      if (withinClip) {
        player.togglePlay();
        return;
      }
    }
    player.seek(clipWindow.startMs / 1000);
    if (!player.isPlaying) {
      player.togglePlay();
    }
  }, [clipWindow.durationMs, clipWindow.startMs, player, track.id]);

  const resolveAudioSourceForVideo = useCallback(async (): Promise<string> => {
    const localUri = resolveLocalDeviceAudioUri(track);
    if (localUri) return localUri;
    if (track.audioUrl && (track.audioUrl.startsWith("file://") || track.audioUrl.startsWith("content://"))) {
      return track.audioUrl;
    }
    const cachedStream = getVerifiedPlayableStream(track.id);
    if (cachedStream?.url) return cachedStream.url;
    if (track.audioUrl) return track.audioUrl;
    try {
      const refreshed = await api.refreshStreamUrl(
        track.id,
        track.pageUrl,
        track.title,
        track.artistName,
      );
      if (refreshed?.streamUrl) return refreshed.streamUrl;
      if (refreshed?.audioUrl) return refreshed.audioUrl;
    } catch {}
    return "";
  }, [track]);

  const handleExportPng = useCallback(async () => {
    if (!selectedLines.length || busyMode) return;
    void triggerHapticFeedback("tap");
    setBusyMode("png");
    setErrorMsg(null);
    setExportedResult(null);
    try {
      let coverForCanvas = resolvedCover || track.coverUrl;
      if (isAndroidNative() && (!coverForCanvas || !coverForCanvas.startsWith("data:"))) {
        const nativeCover = await fetchNativeImageAsDataUrl(coverForCanvas, {
          authToken: getApiToken() || undefined,
          trackId: track.id,
        }).catch(() => null);
        if (nativeCover) {
          coverForCanvas = nativeCover;
        }
      }
      const dataUrl = await renderLyricStoryCardPng({
        title: track.title,
        artist: track.artistName,
        coverUrl: coverForCanvas,
        theme,
        lines: selectedLines,
        includeTranslation: includeTranslation && hasTranslations,
      });

      if (isAndroidNative()) {
        const cleanTitle = (track.title || "Soundify").replace(/[^\w\s-]/g, "").trim() || "Story";
        const saved = await saveNativeStoryImage(dataUrl, `Soundify_${cleanTitle}_${Date.now()}.png`);
        setExportedResult({
          kind: "png",
          filePath: saved.filePath,
          dataUrl,
          gallerySaved: Boolean(saved.contentUri),
        });
        void triggerHapticFeedback("downloadComplete");
      } else {
        const a = document.createElement("a");
        a.href = dataUrl;
        a.download = `${track.title || "soundify"}-story.png`;
        a.click();
        setExportedResult({ kind: "png", dataUrl, gallerySaved: true });
      }
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : isFa ? "خطا در ساخت کارت استوری" : "Failed to export image");
    } finally {
      setBusyMode(null);
    }
  }, [
    busyMode,
    hasTranslations,
    includeTranslation,
    isFa,
    resolvedCover,
    selectedLines,
    theme,
    track.artistName,
    track.coverUrl,
    track.id,
    track.title,
  ]);

  const handleExportVideo = useCallback(async () => {
    if (!selectedLines.length || busyMode) return;
    void triggerHapticFeedback("tap");
    if (!isAndroidNative()) {
      setErrorMsg(
        isFa
          ? "ساخت ویدیو MP4 روی نسخه اندروید پشتیبانی می‌شود. روی وب از کارت PNG استفاده کنید."
          : "MP4 video export runs natively on Android. Use PNG Story on web.",
      );
      return;
    }
    setBusyMode("mp4");
    setVideoProgress(5);
    setErrorMsg(null);
    setExportedResult(null);
    try {
      const audioUrl = await resolveAudioSourceForVideo();
      const coverBase64 = resolvedCover?.startsWith("data:") ? resolvedCover : undefined;
      const coverHttp = resolvedCover && !resolvedCover.startsWith("data:") ? resolvedCover : undefined;

      const res = await exportNativeLyricVideo({
        trackId: track.id,
        audioUrl,
        coverUrl: coverHttp,
        coverBase64,
        authToken: getApiToken() || undefined,
        title: track.title || "Soundify",
        artist: track.artistName || "",
        startMs: clipWindow.startMs,
        durationMs: clipWindow.durationMs,
        theme,
        lyrics: selectedLines,
        saveToGallery: true,
      });

      if (!res.success || !res.filePath) {
        throw new Error(isFa ? "ساخت ویدیو با خطا مواجه شد" : "Video export failed");
      }
      setVideoProgress(100);
      setExportedResult({
        kind: "mp4",
        filePath: res.filePath,
        gallerySaved: res.gallerySaved,
      });
      void triggerHapticFeedback("downloadComplete");
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : isFa ? "خطا در رندر ویدیو MP4" : "Failed to render MP4 video");
    } finally {
      setBusyMode(null);
    }
  }, [
    busyMode,
    clipWindow.durationMs,
    clipWindow.startMs,
    isFa,
    resolveAudioSourceForVideo,
    resolvedCover,
    selectedLines,
    theme,
    track.artistName,
    track.id,
    track.title,
  ]);

  const handleShareResult = useCallback(async () => {
    if (!exportedResult) return;
    void triggerHapticFeedback("tap");
    if (exportedResult.filePath && isAndroidNative()) {
      await shareNativeMediaFile(
        exportedResult.filePath,
        exportedResult.kind === "mp4" ? "video/mp4" : "image/png",
        `${track.title} — ${track.artistName}`,
      );
    }
  }, [exportedResult, track.artistName, track.title]);

  const previewCardClasses =
    theme === "minimal"
      ? "bg-gradient-to-b from-white to-[#f4f6fa] text-[#111318] border-black/10"
      : theme === "obsidian"
        ? "bg-gradient-to-b from-[#121318] to-[#0a0b0e] text-white border-white/15"
        : theme === "vibrant"
          ? "bg-gradient-to-br from-indigo-700/90 via-fuchsia-800/85 to-[#0c0d14] text-white border-white/25"
          : "bg-white/[0.11] backdrop-blur-md text-white border-white/35";

  const vibrantCardStyle: React.CSSProperties | undefined =
    theme === "vibrant" && track.accentColor
      ? {
          backgroundImage: `linear-gradient(135deg, color-mix(in srgb, ${track.accentColor} 64%, #0f111a) 0%, color-mix(in srgb, ${track.accentColor} 34%, #090a10) 100%)`,
        }
      : undefined;

  const isMinimalTheme = theme === "minimal";
  const canPreviewClip = Boolean(player && player.currentTrack?.id === track.id);

  return createPortal(
    <dialog
      ref={dialogRef}
      dir={dir}
      data-custom-backdrop="true"
      className="sf-picker-dialog"
      aria-label={isFa ? "استوری لیریک" : "Lyric Story"}
      onCancel={(e) => {
        e.preventDefault();
        if (!busyMode) requestClose();
      }}
      onTouchStart={(e) => e.stopPropagation()}
      onTouchMove={(e) => e.stopPropagation()}
      onTouchEnd={(e) => e.stopPropagation()}
    >
      <div
        ref={backdropRef}
        data-sheet-backdrop="true"
        onClick={() => {
          if (!busyMode) requestClose();
        }}
        aria-hidden="true"
        className="sf-lg-sheet-backdrop fixed inset-0 bg-black/55"
      />
      <div
        ref={sheetRef}
        className={`sf-picker-sheet sf-lg-sheet-surface relative z-10 w-full max-w-[480px] max-h-[84dvh] flex flex-col overflow-hidden rounded-t-[28px] sm:rounded-[28px] bg-white/96 dark:bg-[#121215]/96 border border-black/[0.08] dark:border-white/[0.12] shadow-[0_24px_72px_rgba(0,0,0,0.52)] text-[var(--sf-text)] ${isClosing ? "pointer-events-none" : ""}`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Minimal Draggable Fixed Header */}
        <div {...dragHandlers} className="shrink-0 px-5 pt-1.5 pb-2 touch-none select-none cursor-grab active:cursor-grabbing">
          <div
            data-sheet-drag-handle="true"
            aria-hidden="true"
            className="mx-auto h-8 w-28 flex items-center justify-center touch-none cursor-grab active:cursor-grabbing sm:hidden"
          >
            <span className="h-[4.5px] w-10 rounded-full bg-black/15 dark:bg-white/25" />
          </div>
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-[16px] font-bold tracking-tight truncate">
              {isFa ? "استوری و ویدیو لیریک" : "Lyric Story & Video"}
            </h2>
            <Button
              variant="ghost"
              icon={<XIcon size={18} weight="bold" />}
              disabled={Boolean(busyMode)}
              onClick={() => requestClose()}
              aria-label={isFa ? "بستن" : "Close"}
            />
          </div>
        </div>

        {/* Scrollable Clean Workspace */}
        <div data-sheet-scroll="true" className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 pb-3 space-y-3">
          {/* Centered WYSIWYG Editorial Poster Preview Card */}
          <div
            style={vibrantCardStyle}
            className={`relative overflow-hidden rounded-[22px] border px-4 py-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_12px_30px_rgba(0,0,0,0.3)] transition-all ${previewCardClasses}`}
          >
            {theme === "glass" && resolvedCover && (
              <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
                <img
                  src={resolvedCover}
                  alt=""
                  className="h-full w-full object-cover scale-125 blur-2xl saturate-175 brightness-90"
                />
                <div className="absolute inset-0 bg-gradient-to-b from-white/[0.16] via-black/22 to-black/38" />
              </div>
            )}

            {theme === "vibrant" && track.accentColor && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -top-12 start-1/3 h-44 w-44 rounded-full opacity-55 blur-3xl"
                style={{ backgroundColor: track.accentColor }}
              />
            )}

            {/* Sleek Horizontal Editorial Header (Cover Left + Title/Artist Middle + EQ Pill & Audio Preview Right) */}
            <div dir="ltr" className="relative z-10 flex items-center gap-3 pb-3">
              <div className="h-12 w-12 shrink-0 rounded-xl overflow-hidden shadow-md border border-black/10 dark:border-white/25">
                <OptimizedTrackImage
                  src={resolvedCover}
                  trackId={track.id}
                  trackTitle={track.title}
                  artistName={track.artistName}
                  accentColor={track.accentColor}
                  alt={track.title}
                  className="h-full w-full object-cover"
                />
              </div>
              <div className="min-w-0 flex-1 text-left">
                <div dir="auto" className="text-[13.5px] font-extrabold tracking-tight truncate">
                  {track.title}
                </div>
                <div dir="auto" className="text-[11px] opacity-75 truncate">
                  {track.artistName}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span
                  aria-hidden="true"
                  className={`inline-flex items-center gap-[2px] px-2.5 py-1.5 rounded-full border ${
                    isMinimalTheme
                      ? "bg-black/[0.05] border-black/10"
                      : theme === "glass"
                        ? "bg-white/15 border-white/25"
                        : "bg-white/10 border-white/15"
                  }`}
                >
                  <span className={`w-[2px] h-1.5 rounded-full ${isMinimalTheme ? "bg-zinc-700/80" : "bg-white/85"}`} />
                  <span className={`w-[2px] h-2.5 rounded-full ${isMinimalTheme ? "bg-zinc-700/80" : "bg-white/85"}`} />
                  <span className={`w-[2px] h-3.5 rounded-full ${isMinimalTheme ? "bg-zinc-900" : "bg-white"}`} />
                  <span className={`w-[2px] h-2.5 rounded-full ${isMinimalTheme ? "bg-zinc-700/80" : "bg-white/85"}`} />
                  <span className={`w-[2px] h-1.5 rounded-full ${isMinimalTheme ? "bg-zinc-700/80" : "bg-white/85"}`} />
                </span>
                {canPreviewClip && (
                  <button
                    type="button"
                    onClick={handlePreviewAudioClip}
                    aria-label={isFa ? "تست صدای برش" : "Preview audio clip"}
                    className={`h-8 w-8 rounded-full inline-flex items-center justify-center border transition-all cursor-pointer ${
                      isMinimalTheme
                        ? "bg-black/[0.06] hover:bg-black/[0.1] border-black/10 text-zinc-900"
                        : "bg-white/16 hover:bg-white/24 border-white/22 text-white"
                    }`}
                  >
                    {player?.isPlaying ? <PauseIcon size={13} weight="fill" /> : <PlayIcon size={13} weight="fill" />}
                  </button>
                )}
              </div>
            </div>

            {/* Subtle Gradient Hairline Divider */}
            <div
              aria-hidden="true"
              className={`relative z-10 h-px w-full mb-3 bg-gradient-to-r from-transparent ${
                isMinimalTheme ? "via-black/15" : "via-white/25"
              } to-transparent`}
            />

            <div
              className={`relative z-10 py-0.5 text-center ${
                selectedLines.length > 5
                  ? "space-y-1 max-h-[195px] overflow-y-auto overscroll-contain pe-0.5"
                  : "space-y-1.5"
              }`}
            >
              {selectedLines.length > 0 ? (
                selectedLines.map((line, i) => (
                  <div
                    key={`${line.timeMs}-${i}`}
                    dir={hasRtlCharacters(line.text) ? "rtl" : "ltr"}
                    className="space-y-0.5 text-center"
                  >
                    <p
                      className={
                        selectedLines.length > 5
                          ? "text-[12px] font-extrabold leading-[1.38]"
                          : "text-[14px] font-extrabold leading-[1.45]"
                      }
                    >
                      {line.text}
                    </p>
                    {includeTranslation && line.translation?.trim() && (
                      <p
                        dir={hasRtlCharacters(line.translation) ? "rtl" : "ltr"}
                        className={
                          selectedLines.length > 5
                            ? "text-[10px] opacity-70 leading-snug"
                            : "text-[11px] opacity-70 leading-snug"
                        }
                      >
                        {line.translation}
                      </p>
                    )}
                  </div>
                ))
              ) : (
                <p className="text-xs opacity-70 py-1.5">
                  {isFa ? "حداقل یک خط انتخاب کنید" : "Select at least 1 line"}
                </p>
              )}
            </div>

            {/* Unified Slim LTR Progress Bar + Playhead Dot */}
            <div
              dir="ltr"
              aria-hidden="true"
              className={`relative z-10 mt-3.5 w-full h-[3.5px] rounded-full flex items-center ${
                isMinimalTheme ? "bg-black/12" : "bg-white/20"
              }`}
            >
              <div className={`h-full w-[42%] rounded-full relative ${isMinimalTheme ? "bg-[#111318]" : "bg-white"}`}>
                <span className={`absolute right-0 top-1/2 -translate-y-1/2 h-2 w-2 rounded-full ${isMinimalTheme ? "bg-[#111318]" : "bg-white shadow-[0_0_8px_rgba(255,255,255,0.85)]"}`} />
              </div>
            </div>

            <div
              dir="ltr"
              className="relative z-10 mt-2.5 flex items-center justify-between gap-2 text-[10.5px] font-semibold opacity-85"
            >
              <span className="inline-flex items-center gap-1.5">
                <img
                  src="/images/logo-glyph-white.png"
                  alt=""
                  aria-hidden="true"
                  className={`h-3.5 w-3.5 object-contain ${isMinimalTheme ? "brightness-0 opacity-85" : ""}`}
                />
                <span>Soundify</span>
                <span className="opacity-45">•</span>
                <span className="font-mono tabular-nums opacity-80">
                  {formatDuration(clipWindow.startMs / 1000)}–{formatDuration((clipWindow.startMs + clipWindow.durationMs) / 1000)}
                </span>
              </span>
              <span
                className={`px-2 py-0.5 rounded-full text-[9px] font-bold tracking-wider uppercase ${
                  isMinimalTheme ? "bg-black/[0.06] text-black/70" : "bg-white/12 text-white/80"
                }`}
              >
                LYRICS
              </span>
            </div>
          </div>

          {/* Slim Single-Row Theme Pills */}
          <div className="grid grid-cols-4 gap-1.5">
            {THEME_ITEMS.map((item) => {
              const active = theme === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    void triggerHapticFeedback("selection");
                    setTheme(item.id);
                  }}
                  className={`min-h-[38px] rounded-xl px-2 text-[11.5px] font-semibold inline-flex items-center justify-center gap-1.5 border transition-all cursor-pointer ${
                    active
                      ? "border-slate-950 dark:border-white bg-black/[0.08] dark:bg-white/[0.14] text-[var(--sf-text)]"
                      : "border-black/[0.07] dark:border-white/[0.09] bg-black/[0.025] dark:bg-white/[0.03] text-[var(--sf-muted)]"
                  }`}
                >
                  <span className={`h-2.5 w-2.5 rounded-full shrink-0 border border-white/25 ${item.dot}`} />
                  <span className="truncate">{isFa ? item.labelFa : item.labelEn}</span>
                </button>
              );
            })}
          </div>

          {/* Compact Single Audio Trim Strip */}
          <div className="rounded-2xl bg-black/[0.03] dark:bg-white/[0.045] border border-black/[0.06] dark:border-white/[0.08] px-3 py-2 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <GlassSegmented
                aria-label={isFa ? "مدت ویدیو" : "Clip duration"}
                size="xs"
                value={String(clipSec)}
                onValueChange={(v) => handleClipDurationChange(Number(v) as StoryClipDurationSec)}
                items={[
                  { value: "15", label: "15s" },
                  { value: "20", label: "20s" },
                  { value: "30", label: "30s" },
                ]}
              />
              <div dir="ltr" className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setOffsetAdjustMs((v) => v - 1000)}
                  className="min-h-[32px] min-w-[36px] px-2 rounded-lg text-[11px] font-mono font-semibold bg-black/[0.06] dark:bg-white/[0.09] hover:bg-black/[0.1] dark:hover:bg-white/[0.15] cursor-pointer"
                >
                  -1s
                </button>
                <span className="text-[11px] font-mono tabular-nums min-w-[40px] text-center font-semibold">
                  {formatDuration(clipWindow.startMs / 1000)}
                </span>
                <button
                  type="button"
                  onClick={() => setOffsetAdjustMs((v) => v + 1000)}
                  className="min-h-[32px] min-w-[36px] px-2 rounded-lg text-[11px] font-mono font-semibold bg-black/[0.06] dark:bg-white/[0.09] hover:bg-black/[0.1] dark:hover:bg-white/[0.15] cursor-pointer"
                >
                  +1s
                </button>
              </div>
            </div>

            {hasTranslations && (
              <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-black/[0.05] dark:border-white/[0.07]">
                <span className="text-[12px] font-medium text-[var(--sf-muted)]">
                  {isFa ? "نمایش زیرنویس ترجمه" : "Translation subtitle"}
                </span>
                <Switch
                  aria-label={isFa ? "نمایش زیرنویس ترجمه" : "Include translation"}
                  checked={includeTranslation}
                  onCheckedChange={setIncludeTranslation}
                />
              </div>
            )}
          </div>

          {/* Subtle Frosted Lyric Picker Rows (No chunky solid white slabs) */}
          <div>
            <div className="flex items-center justify-between text-[11.5px] font-semibold text-[var(--sf-muted)] mb-1.5">
              <span>
                {isFa
                  ? `انتخاب خطوط (۱ تا ${toPersianDigits(maxSelectableLines)} خط — ${toPersianDigits(clipSec)} ثانیه)`
                  : `Select lines (1–${maxSelectableLines})`}
              </span>
              <span dir="ltr" className="font-mono tabular-nums">{selectedIndices.length}/{maxSelectableLines}</span>
            </div>
            <div className="max-h-[152px] overflow-y-auto overscroll-contain space-y-1 pe-0.5">
              {lyrics.map((line, idx) => {
                const selected = selectedIndices.includes(idx);
                return (
                  <button
                    key={`${idx}-${line.timeMs}`}
                    type="button"
                    onClick={() => toggleLineSelection(idx)}
                    className={`w-full min-h-[38px] text-start px-3 py-1.5 rounded-xl text-[12px] flex items-center justify-between gap-2 border transition-all cursor-pointer ${
                      selected
                        ? "bg-black/[0.08] dark:bg-white/[0.15] border-black/20 dark:border-white/30 text-[var(--sf-text)] font-bold"
                        : "bg-transparent border-black/[0.04] dark:border-white/[0.05] text-[var(--sf-muted)] hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0 flex-1">
                      <span
                        className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                          selected ? "bg-slate-950 dark:bg-white" : "bg-black/20 dark:bg-white/20"
                        }`}
                      />
                      <span className="truncate" dir={hasRtlCharacters(line.text) ? "rtl" : "ltr"}>
                        {line.text}
                      </span>
                    </span>
                    <span dir="ltr" className="text-[10.5px] font-mono tabular-nums opacity-80 shrink-0">
                      {formatDuration(line.timeMs / 1000)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Sticky Bottom Action Bar Clearing Android Navigation Bar */}
        <div className="shrink-0 px-5 pt-2.5 pb-[calc(1.25rem+var(--safe-area-bottom,0px))] border-t border-black/[0.06] dark:border-white/[0.08] space-y-2">
          {errorMsg && (
            <div className="rounded-xl bg-rose-500/12 border border-rose-500/30 px-3 py-1.5 text-[11.5px] text-rose-600 dark:text-rose-300">
              {errorMsg}
            </div>
          )}

          {exportedResult && (
            <div className="rounded-xl bg-emerald-500/12 border border-emerald-500/30 px-3 py-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-emerald-700 dark:text-emerald-300 min-w-0">
                <CheckCircleIcon size={16} weight="fill" className="shrink-0" />
                <span className="truncate">
                  {exportedResult.kind === "mp4"
                    ? isFa
                      ? "ویدیو در گالری ذخیره شد"
                      : "MP4 saved to Gallery"
                    : isFa
                      ? "تصویر در گالری ذخیره شد"
                      : "Image saved to Gallery"}
                </span>
              </div>
              {exportedResult.filePath && (
                <button
                  type="button"
                  onClick={() => void handleShareResult()}
                  className="sf-btn sf-btn-filled min-h-[32px] px-3 rounded-full inline-flex items-center gap-1 text-[11.5px] font-semibold bg-slate-950 text-white dark:bg-white dark:text-slate-950 cursor-pointer shrink-0 active:scale-[0.96]"
                >
                  <ShareNetworkIcon size={13} weight="bold" aria-hidden="true" />
                  <span>{isFa ? "اشتراک" : "Share"}</span>
                </button>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2.5">
            <Button
              variant="glass"
              disabled={!selectedLines.length || Boolean(busyMode)}
              icon={<ImageIcon size={16} weight="bold" />}
              onClick={() => void handleExportPng()}
              className="w-full"
            >
              {busyMode === "png"
                ? isFa
                  ? "در حال ساخت..."
                  : "Creating..."
                : isFa
                  ? "کارت PNG"
                  : "PNG Story"}
            </Button>
            <button
              type="button"
              disabled={!selectedLines.length || Boolean(busyMode)}
              onClick={() => void handleExportVideo()}
              className="sf-btn sf-btn-filled relative overflow-hidden w-full min-h-[44px] px-4 py-2 rounded-full inline-flex items-center justify-center gap-2 text-sm font-semibold bg-slate-950 text-white dark:bg-white dark:text-slate-950 shadow-[0_6px_18px_rgba(0,0,0,0.22)] hover:opacity-92 active:scale-[0.96] transition-all cursor-pointer disabled:opacity-70 disabled:cursor-not-allowed"
            >
              {busyMode === "mp4" && (
                <span
                  aria-hidden="true"
                  className="absolute inset-y-0 start-0 bg-emerald-500/25 transition-all duration-200"
                  style={{ width: `${Math.max(5, videoProgress)}%` }}
                />
              )}
              <span className="relative z-10 inline-flex items-center gap-1.5">
                {busyMode === "mp4" ? (
                  <DownloadSimpleIcon size={16} weight="bold" aria-hidden="true" />
                ) : (
                  <VideoCameraIcon size={16} weight="bold" aria-hidden="true" />
                )}
                <span className="truncate">
                  {busyMode === "mp4"
                    ? `${isFa ? "در حال ساخت" : "Rendering"} ${videoProgress}%`
                    : isFa
                      ? "ویدیو MP4"
                      : "MP4 Video"}
                </span>
              </span>
            </button>
          </div>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
